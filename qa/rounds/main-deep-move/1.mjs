import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HOW = 'move'
await run('deep')
