import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HEAVY = true
globalThis.THR = 8
globalThis.TURNS = 8
globalThis.PIECES = 20
globalThis.RESTART = true
globalThis.WSONLY = true
globalThis.READY = true
await run('flood')
