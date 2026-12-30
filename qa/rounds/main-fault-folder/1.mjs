import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.FAULT = 'folder'
await run('faulty')
