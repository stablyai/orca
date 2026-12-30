import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.MANY = true
globalThis.CLEAR = true
await run('heldCrash')
