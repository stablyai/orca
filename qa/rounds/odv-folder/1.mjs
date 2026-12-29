import * as q from '../../lib.mjs'
q.log('build the command: ' + q.sh('cmd', ['/c', `cd /d ${q.root} && pnpm run build:cli`], 900000).slice(-300))
const { run } = await import('../../on-device.mjs')
await run(/folder|long old id|no --worktree/)
