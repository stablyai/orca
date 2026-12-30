import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.TABS = 10
await run('reopened')
