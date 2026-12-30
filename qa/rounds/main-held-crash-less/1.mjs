import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.MANY = false
globalThis.LESS = true
await run('heldCrash')
