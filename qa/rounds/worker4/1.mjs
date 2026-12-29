globalThis.QA_WORKERS = true; globalThis.QA_ONLY_4 = true
const { run } = await import('../../mail-hold.mjs')
await run('workers')
