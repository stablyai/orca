import { run } from '../../bad-history.mjs'
globalThis.SMALL = true
globalThis.ON_MAIN = false
await run('burstHost')
