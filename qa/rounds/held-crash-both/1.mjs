import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.MANY = true
globalThis.BOTH = true
globalThis.MEM = true
await run('heldCrash')
