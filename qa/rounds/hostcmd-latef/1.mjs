globalThis.QA_ONLY = '12'
const { run } = await import('../../mail-hold.mjs')
await run('hostcmds')
