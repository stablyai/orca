import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.HOW = 'done'
await run('dueInMove')
