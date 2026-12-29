globalThis.QA_WORKERS = true
const { run } = await import('../../mail-hold.mjs')
await run('launched')
