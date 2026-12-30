import { run } from '../../bad-history.mjs'
globalThis.WHEN = 'after'
globalThis.ON_MAIN = false
await run('lateExit')
