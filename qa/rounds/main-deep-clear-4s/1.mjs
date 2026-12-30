import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HOW = "clear"
globalThis.LIMIT = 4000
await run('deep')
