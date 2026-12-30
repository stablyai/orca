import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.LATE = 'reopen'
await run('reopened')
