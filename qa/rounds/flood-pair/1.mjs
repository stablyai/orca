import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.PAIR = true
await run('flood')
