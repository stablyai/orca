import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.KEEP = null
globalThis.HOW = "wide500"
globalThis.LATEOK = true
await run('deep')
