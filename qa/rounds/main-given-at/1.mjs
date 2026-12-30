import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.WHEN = 'at'
await run('givenUp')
