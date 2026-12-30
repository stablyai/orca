import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.WS = true
globalThis.RESIZE_FIRST = true
await run('wider')
