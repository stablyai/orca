import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.LATE = 'newtab'
await run('reopened')
