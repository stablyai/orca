import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.PAIR = true
await run('flood')
