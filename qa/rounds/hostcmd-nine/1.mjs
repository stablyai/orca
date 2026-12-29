globalThis.QA_MORE = 'nine'
const { run } = await import('../../mail-hold.mjs')
await run('hostcmds')
