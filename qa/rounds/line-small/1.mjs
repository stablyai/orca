import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.GAPLINE = true
globalThis.HOW = "clear"
await run('deep')
