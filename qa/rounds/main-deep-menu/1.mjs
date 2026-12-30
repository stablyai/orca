import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HOW = 'clear'
globalThis.MENU = true
await run('deep')
