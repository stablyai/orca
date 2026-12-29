import { join } from 'node:path'
import * as q from '../../lib.mjs'
globalThis.TIMES = 3; globalThis.THEN_CLICK = true; globalThis.TRACE = join(q.out, 'trace.jsonl')
q.log('build the command: ' + q.sh('cmd', ['/c', `cd /d ${q.root} && pnpm run build:cli`], 900000).slice(-300))
const { run } = await import('../../idle-pane.mjs')
await run(7)
