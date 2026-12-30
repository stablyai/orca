import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.TABS = 1
await run('reopened')
