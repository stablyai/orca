import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.WHEN = "intime"
await run('givenUp')
