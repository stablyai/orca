import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HEAVY = true
globalThis.PSONLY = true
await run('flood')
