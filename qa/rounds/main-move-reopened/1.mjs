import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.LATE = 'reopen'
await run('reopened')
