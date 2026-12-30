import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.TABS = 20
await run('reopened')
