import { run } from '../../bad-history.mjs'
globalThis.WHEN = 'move'
globalThis.ON_MAIN = false
await run('lateExit')
