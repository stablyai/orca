import { run } from '../../bad-history.mjs'
globalThis.WHEN = 'mini'
globalThis.ON_MAIN = false
await run('lateExit')
