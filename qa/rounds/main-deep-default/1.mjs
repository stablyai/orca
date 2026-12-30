import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HOW = 'quit'
globalThis.KEEP = null
await run('deep')
