import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HOW = 'clear'
globalThis.WS = true
await run('deep')
