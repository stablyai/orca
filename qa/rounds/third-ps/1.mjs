import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.WS = false
globalThis.THIRD = true
await run('wider')
