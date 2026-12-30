import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.WS = false
globalThis.RESIZE_FIRST = false
await run('wider')
