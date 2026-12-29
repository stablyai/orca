import { join } from 'node:path'
import * as q from '../../lib.mjs'

q.log('build the command: ' + q.sh('cmd', ['/c', `cd /d ${q.root} && pnpm run build:cli`], 900000).slice(-300))
globalThis.LONG = true; globalThis.SHORT = true
const { run } = await import('../../idle-pane.mjs')
await run(13)
