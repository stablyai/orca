import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = false
globalThis.ONLY = 'wsl'
await run('bigScreen')
