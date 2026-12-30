import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HOW = 'cancel'
await run('dueInMove')
