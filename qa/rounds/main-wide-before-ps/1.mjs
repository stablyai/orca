import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.WS = false
globalThis.RESIZE_FIRST = false
await run('wider')
