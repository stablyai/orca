globalThis.ONE_BUILD = true
const { run } = await import('../../moved-update.mjs')
await run('forced')
