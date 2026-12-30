import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.WS = true
await run('wider')
