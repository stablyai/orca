import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.WHEN = 'before'
await run('givenUp')
