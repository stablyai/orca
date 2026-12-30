import { run } from '../../bad-history.mjs'
globalThis.WHEN = 'before'
globalThis.ON_MAIN = false
await run('lateExit')
