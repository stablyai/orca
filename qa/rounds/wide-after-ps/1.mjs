import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.WS = false
globalThis.RESIZE_FIRST = true
await run('wider')
