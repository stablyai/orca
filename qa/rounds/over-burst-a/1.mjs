import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HEAVY = true
globalThis.PROBE = true
globalThis.PSONLY = true
globalThis.OVER = "burst"
await run('flood')
