import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.TABS = 1
await run('reopened')
