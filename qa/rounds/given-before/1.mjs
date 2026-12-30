import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.WHEN = 'before'
await run('givenUp')
