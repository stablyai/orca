import { run } from '../../bad-history.mjs'
globalThis.WHEN = 'notice'
globalThis.ON_MAIN = false
await run('lateExit')
