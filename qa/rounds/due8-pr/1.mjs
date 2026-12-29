globalThis.QA_JUST8 = true
globalThis.QA_ONLY = '-'
const { run } = await import('../../mail-hold.mjs')
await run('hostcmds')
