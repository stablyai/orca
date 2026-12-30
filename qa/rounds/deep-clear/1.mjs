import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HOW = 'clear'
await run('deep')
