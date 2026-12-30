import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HEAVY = true
globalThis.SLOW = 900
globalThis.TURNS = 1
globalThis.BACK = 15000
await run('flood')
