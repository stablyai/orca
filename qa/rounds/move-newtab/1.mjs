import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.LATE = 'newtab'
await run('reopened')
