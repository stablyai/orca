import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.FAULT = 'logacl'
await run('faulty')
