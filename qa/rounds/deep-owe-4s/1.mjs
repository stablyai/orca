import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HOW = "owe"
globalThis.LIMIT = 4000
await run('deep')
