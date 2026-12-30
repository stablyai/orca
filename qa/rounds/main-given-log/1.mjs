import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.FEW = true
await run('givenUp')
