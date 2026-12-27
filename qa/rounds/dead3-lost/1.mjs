globalThis.ONE_BUILD = true
globalThis.FAILS = ['lost1', 'lost2']
const { run } = await import('../../moved-update.mjs')
await run('forced2')
