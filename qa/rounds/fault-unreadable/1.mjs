import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.FAULT = 'unreadable'
await run('faulty')
