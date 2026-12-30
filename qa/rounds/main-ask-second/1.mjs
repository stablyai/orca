import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HEAVY = true
globalThis.SLOW = 900
globalThis.TURNS = 3
globalThis.BACK = 10000
await run('flood')
