import { run } from '../../bad-history.mjs'
globalThis.ON_MAIN = process.env.QA_SIDE === 'main'
globalThis.ROUND = Number(process.env.QA_ROUND)
globalThis.PATCHED = globalThis.ROUND > 2
globalThis.HOW = 'steady'
globalThis.KEEP = null
await run('deep')
