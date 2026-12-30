import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.FEW = true
globalThis.STAY = true
await run('givenUp')
