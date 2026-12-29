globalThis.QA_WORKERS = true; globalThis.QA_TERMINAL = true
const { run } = await import('../../mail-hold.mjs')
await run('commands')
