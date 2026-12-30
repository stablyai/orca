import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HEAVY = true
await run('flood')
