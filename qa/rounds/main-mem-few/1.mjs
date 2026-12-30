import { run } from '../../bad-history.mjs'
globalThis.READ = false
globalThis.FEW = true
await run('colourMemory')
