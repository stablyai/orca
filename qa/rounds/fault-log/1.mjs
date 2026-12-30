import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.FAULT = 'log'
await run('faulty')
