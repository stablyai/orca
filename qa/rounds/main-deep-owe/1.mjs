import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HOW = "owe"
await run('deep')
