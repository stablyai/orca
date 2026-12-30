import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.HOW = 'cancel'
await run('dueInMove')
