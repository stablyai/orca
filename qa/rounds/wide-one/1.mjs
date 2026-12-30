import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.ONLY = 'psc'
await run('bigScreen')
