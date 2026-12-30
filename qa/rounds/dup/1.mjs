import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HEAVY = true
globalThis.THR = 8
globalThis.TURNS = 4
await run('flood')
