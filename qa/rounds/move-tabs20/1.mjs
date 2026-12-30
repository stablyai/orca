import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.TABS = 20
await run('reopened')
