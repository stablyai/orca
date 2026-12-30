import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HEAVY = true
globalThis.PSONLY = true
globalThis.PROBE = true
await run('flood')
