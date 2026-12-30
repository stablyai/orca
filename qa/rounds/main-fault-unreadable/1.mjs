import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.FAULT = 'unreadable'
await run('faulty')
