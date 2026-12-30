import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.MANY = true
globalThis.BOTH = true
await run('heldCrash')
