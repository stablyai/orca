import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HEAVY = true
globalThis.PROBE = true
globalThis.PSONLY = true
globalThis.OVER = "wide"
await run('flood')
