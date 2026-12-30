import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HOW = "wakeclear"
globalThis.WS = true
await run('deep')
