import { run } from '../../bad-history.mjs'
globalThis.SMALL = true
globalThis.ON_MAIN = true
await run('burst')
