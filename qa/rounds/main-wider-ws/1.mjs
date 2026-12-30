import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.WS = true
await run('wider')
