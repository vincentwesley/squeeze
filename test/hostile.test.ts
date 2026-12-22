// Hostile inputs whose cost must stay in proportion to their size.
import * as zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { gunzip, gunzipMembers, gzip } from '../src/index.js';

function repeat(member: Uint8Array, n: number): Uint8Array {
  const f = new Uint8Array(member.length * n);
  for (let i = 0; i < n; i++) f.set(member, i * member.length);
  return f;
}

describe('gzip files with many members', () => {
  it('decodes 50,000 empty members (1 MB) quickly, like zlib', () => {
    // Each member used to get an output buffer sized from the rest of the file, so this
    // took about 10 s and gigabytes of zero-filled buffers; it is linear now.
    const f = repeat(gzip(new Uint8Array(0)), 50_000);
    const t = performance.now();
    const out = gunzip(f);
    expect(performance.now() - t).toBeLessThan(3000);
    expect(out.length).toBe(0);
    expect(zlib.gunzipSync(f).length).toBe(0);
  });

  it('joins many small members exactly as zlib does', () => {
    const parts = Array.from({ length: 300 }, (_, i) =>
      new TextEncoder().encode(`member ${i} `.repeat(i % 7)),
    );
    const f = Uint8Array.from(parts.flatMap((p) => [...gzip(p)]));
    const { data, members } = gunzipMembers(f);
    expect(members.length).toBe(300);
    expect(new Uint8Array(zlib.gunzipSync(f))).toEqual(data);
  });

  it('does not keep each later member in an oversized buffer', () => {
    const big = gzip(new Uint8Array(100_000).fill(65));
    const f = Uint8Array.from([...big, ...repeat(gzip(Uint8Array.of(1, 2, 3)), 1000)]);
    const { data, members } = gunzipMembers(f);
    expect(members.length).toBe(1001);
    expect(data.length).toBe(100_000 + 3000);
    expect(data.subarray(100_000, 100_006)).toEqual(Uint8Array.of(1, 2, 3, 1, 2, 3));
  });
});

describe('PNG text chunks', () => {
  it('keeps a tEXt keyword named __proto__ as text', async () => {
    const { encodePng } = await import('../src/index.js');
    const { decodePng } = await import('../src/png/decode.js');
    const img = { width: 1, height: 1, data: Uint8Array.of(1, 2, 3, 255) };
    const png = encodePng(img, { text: JSON.parse('{"__proto__": "x", "Title": "t"}') });
    const { text } = decodePng(png);
    expect(Object.keys(text).sort()).toEqual(['Title', '__proto__']);
    expect(Object.getPrototypeOf(text)).toBe(Object.prototype);
    expect(text.Title).toBe('t');
  });
});
