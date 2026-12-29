globalThis.QA_CLONE = true
globalThis.QA_MORE = 'all'
const { run } = await import('../../mail-hold.mjs')
await run('hostcmds')
