import { run } from '../../bad-history.mjs'
globalThis.READ = true
globalThis.FEW = false
await run('colourMemory')
