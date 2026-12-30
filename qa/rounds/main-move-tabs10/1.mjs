import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.TABS = 10
await run('reopened')
