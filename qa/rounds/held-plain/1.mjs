import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.MANY = false
await run('heldPlain')
