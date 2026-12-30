import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.MANY = true
globalThis.CLEAR = 'ps51'
await run('heldCrash')
