# CLAUDE.md

## Progress notes (every session)

Before a session ends, update `docs/HANDOVER.md`. Both of Vin's Claude accounts start from it, and his project tracker is synced from it each day. Keep a `## Status` section at the top of that file with these five lines, current and short:

- Status: one of Next, Planning, Building, In review, Shipped, Paused
- Updated: the date (YYYY-MM-DD)
- This session: what changed
- Next step: the single next thing to do
- Waiting on Vin: anything only Vin can do, or "nothing"

Commit it with the session's work. Skip this only when the session changed nothing.

## Done when

The decompressor inflates a public gzip test corpus byte for byte, the compressor's output reads back with zlib, the PNG codec round-trips images, and the visualiser is live at a public URL.

Once this is met, the project is finished: don't add features or polish, only fix real bugs.
