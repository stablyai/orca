import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HEAVY = true
await run('flood')
