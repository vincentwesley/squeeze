#!/usr/bin/env node
// Download the public test corpora into .cache/corpora, verifying pinned SHA-256 hashes.
// Usage: node scripts/fetch-corpora.mjs [--silesia] [--all]
// The corpora are never committed or bundled (see docs/RESEARCH.md for licences).

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const CORPORA_DIR = process.env.SQUEEZE_CORPORA_DIR ?? join(root, '.cache', 'corpora');

const SOURCES = {
  canterbury: {
    url: 'https://corpus.canterbury.ac.nz/resources/cantrbry.tar.gz',
    mirrors: [
      'http://corpus.canterbury.ac.nz/resources/cantrbry.tar.gz',
      'https://web.archive.org/web/2024id_/https://corpus.canterbury.ac.nz/resources/cantrbry.tar.gz',
    ],
    sha256: 'f140e8a5b73d3f53198555a63bfb827889394a42f20825df33c810c3d5e3f8fb',
    kind: 'tgz',
    // Fallback when every tarball URL fails: a zip of the same 11 files from
    // data-compression.info, accepted only if each file matches its pinned hash.
    zipMirrors: ['https://www.data-compression.info/files/corpora/canterburycorpus.zip'],
    // Pinned 15 Dec 2026 from the zip; every size matches bench/results.json, which was
    // measured on the files from the pinned tarball above.
    files: {
      'alice29.txt': '7467306ee0feed4971260f3c87421154a05be571d944e9cb021a5713700c38f0',
      'asyoulik.txt': 'eaa3526fe53859f34ecdf255712f9ecf0b2c903451d4755b2edaa2e2599cb0fc',
      'cp.html': 'e0cd21cef5b6c4069461e949be100080c3ce887de6f1dd8626c480528efaaf61',
      'fields.c': '85d73e354cc50cec76cb5a50537cf8dc035f8cbb8480f9e1cbe2f7d6c23393c7',
      'grammar.lsp': '1b0805dfc0ae706b35aac2bb4e15f02485efd24dda5dbd29de7b2f84d1a88c15',
      'kennedy.xls': '9af47239ca29dfe20e633f80bbbb9a4cc9783d0803d7b2b5626f42e4c3790420',
      'lcet10.txt': '5314ba1dbb03f471df88bec6cd120a938ef60d0fd3511c5c1dce61bf7463245f',
      'plrabn12.txt': '07e2e0b461af78c7c647cb53dab39de560198e16f799b4516eccf0fbd69f764c',
      ptt5: '0ec3a75089bb52342813496b17e51377bc9eba3cb519a444d67025354841d650',
      sum: 'ee5733cd76ecc2f9d8ff156adc3c02a7a851051dcf43a2d56ff4ee4ff606bdb3',
      'xargs.1': 'c58aeb5d2d1e12751d47e7412b45784405fc30a5671b03d480fa05776e183619',
    },
  },
  pngsuite: {
    url: 'http://www.schaik.com/pngsuite/PngSuite-2017jul19.tgz',
    mirrors: ['https://web.archive.org/web/2024id_/http://www.schaik.com/pngsuite/PngSuite-2017jul19.tgz'],
    sha256: '0294b244c95a8342c01b00010cf34abdcabc7c6a34fd0fe1bd963917537bfdc8',
    kind: 'tgz',
  },
  silesia: {
    url: 'https://sun.aei.polsl.pl//~sdeor/corpus/silesia.zip',
    mirrors: ['https://web.archive.org/web/2024id_/https://sun.aei.polsl.pl//~sdeor/corpus/silesia.zip'],
    sha256: '0626e25f45c0ffb5dc801f13b7c82a3b75743ba07e3a71835a41e3d9f63c77af',
    kind: 'zip',
  },
};

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

const MAX_ATTEMPTS = 4;

/** How long to wait before retrying: the server's Retry-After when it is rate limiting (capped), else a growing backoff. */
export function retryDelayMs(attempt, status, retryAfter) {
  if (status === 429 || status === 503) {
    const secs = retryAfter ? Number(retryAfter) : NaN;
    if (Number.isFinite(secs) && secs >= 0) return Math.min(secs, 120) * 1000;
    return 15000 * attempt;
  }
  return 2000 * attempt;
}

/**
 * Corpora named in SQUEEZE_SKIP_CORPORA (comma separated) are neither downloaded nor tested.
 * CI sets it for Canterbury, whose site refuses CI runners: the corpus states no licence,
 * so it can't be hosted elsewhere. Run `npm run test:corpora` locally to cover it.
 */
export function skippedCorpora(env = process.env) {
  return new Set(
    (env.SQUEEZE_SKIP_CORPORA ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

async function download(url) {
  for (let attempt = 1; ; attempt++) {
    let status = 0;
    let retryAfter = null;
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'squeeze-test-corpus-fetch/1.0' } });
      status = res.status;
      retryAfter = res.headers.get('retry-after');
      // 403 and 404 do not change on a retry: move on to the next source straight away.
      if (status === 403 || status === 404) throw Object.assign(new Error(`HTTP ${status}`), { final: true });
      if (!res.ok) throw new Error(`HTTP ${status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (e.final || attempt >= MAX_ATTEMPTS) throw new Error(`download failed for ${url}: ${e.message}`);
      await new Promise((r) => setTimeout(r, retryDelayMs(attempt, status, retryAfter)));
    }
  }
}

/** Try the primary URL, then each mirror; accept only bytes matching the pinned hash. */
async function downloadVerified(name, src) {
  const errors = [];
  for (const url of [src.url, ...(src.mirrors ?? [])]) {
    try {
      process.stderr.write(`downloading ${name} from ${url}\n`);
      const buf = await download(url);
      const got = sha256(buf);
      if (got === src.sha256) return buf;
      errors.push(`${url}: SHA-256 mismatch (got ${got})`);
    } catch (e) {
      errors.push(e.message);
    }
  }
  const err = new Error(`${name}: every source failed:\n  ${errors.join('\n  ')}`);
  err.errors = errors;
  throw err;
}

function unzip(archive, dir) {
  try {
    execFileSync('unzip', ['-o', '-q', '-j', archive, '-d', dir]);
  } catch {
    execFileSync('python3', ['-I', '-m', 'zipfile', '-e', archive, dir]);
  }
}

/** List regular files under dir (any depth) by base name. */
function filesByName(dir, out = new Map()) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) filesByName(p, out);
    else out.set(f, p);
  }
  return out;
}

/**
 * Fallback for a tarball source: fetch a zip mirror and copy its files into dir,
 * but only if every pinned file is present with the pinned SHA-256.
 * With no pins yet it prints each file's hash and size, then refuses.
 */
async function fetchFromZipMirrors(name, src, dir, errors) {
  for (const url of src.zipMirrors ?? []) {
    const tmp = mkdtempSync(join(tmpdir(), `squeeze-${name}-`));
    try {
      process.stderr.write(`downloading ${name} from ${url}\n`);
      const zip = join(tmp, 'mirror.zip');
      writeFileSync(zip, await download(url));
      const out = join(tmp, 'files');
      mkdirSync(out);
      unzip(zip, out);
      const found = filesByName(out);
      const pins = Object.entries(src.files ?? {});
      if (pins.length === 0) {
        for (const [f, p] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
          const buf = readFileSync(p);
          process.stderr.write(`  ${f}  ${buf.length} bytes  sha256 ${sha256(buf)}\n`);
        }
        errors.push(`${url}: no per-file hashes are pinned for ${name}, so it is not trusted`);
        continue;
      }
      const bad = pins.filter(([f, h]) => !found.has(f) || sha256(readFileSync(found.get(f))) !== h);
      if (bad.length) {
        errors.push(`${url}: ${bad.map(([f]) => f).join(', ')} missing or not matching the pinned SHA-256`);
        continue;
      }
      mkdirSync(dir, { recursive: true });
      for (const [f] of pins) copyFileSync(found.get(f), join(dir, f));
      return true;
    } catch (e) {
      errors.push(e.message);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  return false;
}

export async function fetchCorpus(name) {
  const src = SOURCES[name];
  const dir = join(CORPORA_DIR, name);
  const stamp = join(dir, '.sha256');
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === src.sha256) return dir;
  mkdirSync(dir, { recursive: true });
  const archive = join(CORPORA_DIR, `${name}.${src.kind === 'zip' ? 'zip' : 'tgz'}`);
  let buf = existsSync(archive) ? readFileSync(archive) : null;
  if (!buf || sha256(buf) !== src.sha256) {
    try {
      buf = await downloadVerified(name, src);
    } catch (e) {
      if (!src.zipMirrors || !(await fetchFromZipMirrors(name, src, dir, e.errors ?? []))) {
        throw new Error(`${name}: every source failed:\n  ${(e.errors ?? [e.message]).join('\n  ')}`);
      }
      writeFileSync(stamp, src.sha256);
      process.stderr.write(`${name}: ${readdirSync(dir).length - 1} files in ${dir} (from the zip mirror)\n`);
      return dir;
    }
    writeFileSync(archive, buf);
  }
  if (src.kind === 'tgz') execFileSync('tar', ['xzf', archive, '-C', dir]);
  else {
    try {
      execFileSync('unzip', ['-o', '-q', archive, '-d', dir]);
    } catch {
      execFileSync('python3', ['-I', '-m', 'zipfile', '-e', archive, dir]);
    }
  }
  writeFileSync(stamp, src.sha256);
  process.stderr.write(`${name}: ${readdirSync(dir).length - 1} files in ${dir}\n`);
  return dir;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const names = ['canterbury', 'pngsuite'];
  if (args.includes('--silesia') || args.includes('--all')) names.push('silesia');
  const skip = skippedCorpora();
  for (const n of names) {
    if (skip.has(n)) process.stderr.write(`${n}: skipped (SQUEEZE_SKIP_CORPORA)\n`);
    else await fetchCorpus(n);
  }
}
