import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HOW = "owe"
globalThis.LIMIT = 1000
await run('deep')
