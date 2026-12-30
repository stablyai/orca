import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.MANY = true
globalThis.AGENT = true
await run('heldCrash')
