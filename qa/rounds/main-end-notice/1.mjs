import { run } from '../../bad-history.mjs'
globalThis.WHEN = 'notice'
globalThis.ON_MAIN = true
await run('lateExit')
