import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HOW = "burst"
globalThis.KEEP = null
await run('deep')
