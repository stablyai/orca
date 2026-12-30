import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HOW = 'quit'
globalThis.KEEP = null
await run('deep')
