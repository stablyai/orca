import { run } from '../../bad-history.mjs'
globalThis.WHEN = 'at'
globalThis.ON_MAIN = false
await run('lateExit')
