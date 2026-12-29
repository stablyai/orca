globalThis.QA_SRC = true
globalThis.QA_MORE = 'all'
globalThis.QA_ONLY = '-'
const { run } = await import('../../mail-hold.mjs')
await run('hostcmds')
