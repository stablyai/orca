import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HOW = "burst"
globalThis.KEEP = null
await run('deep')
