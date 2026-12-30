import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.MANY = true
globalThis.NEWEST = true
await run('heldCrash')
