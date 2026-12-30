import { run } from '../../bad-history.mjs'
globalThis.WHEN = 'at'
globalThis.ON_MAIN = true
await run('lateExit')
