import { run } from '../../bad-history.mjs'
globalThis.READ = false
globalThis.FEW = false
await run('colourMemory')
