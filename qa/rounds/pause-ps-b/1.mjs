import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HEAVY = true
globalThis.PROBE = true
globalThis.SLOW = 1500
globalThis.TURNS = 1
globalThis.BACK = 15000
globalThis.PAUSE = 40
globalThis.PSONLY = true
await run('flood')
