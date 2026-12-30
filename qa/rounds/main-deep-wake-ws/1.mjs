import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HOW = "wakeclear"
globalThis.WS = true
await run('deep')
