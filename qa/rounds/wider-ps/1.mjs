import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.WS = false
await run('wider')
