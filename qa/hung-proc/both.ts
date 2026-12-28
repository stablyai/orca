// the cases of run.ts, then those of beat.ts, one after the other in the same distro
import { join } from 'node:path'
let bad = 0
for (const f of ['run.ts', 'beat.ts']) { const p = Bun.spawn([process.execPath, join(import.meta.dir, f), ...process.argv.slice(2)], { stdout: 'inherit', stderr: 'inherit', env: process.env }); if (await p.exited) bad = 1 }
process.exit(bad)
