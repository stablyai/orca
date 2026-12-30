import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.FEW = true
await run('givenUp')
