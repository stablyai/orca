import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.KEEP = null
globalThis.HOW = "wide500"
await run('deep')
