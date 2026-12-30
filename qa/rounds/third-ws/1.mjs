import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.WS = true
globalThis.THIRD = true
await run('wider')
