import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = true
globalThis.ONLY = 'wsl'
await run('bigScreen')
