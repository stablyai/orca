globalThis.QA_DUE_RUNS = true
const { run } = await import('../../mail-hold.mjs')
await run('dueaway')
