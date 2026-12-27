globalThis.ONE_BUILD = true
globalThis.FAILS = ['timeout']
const { run } = await import('../../moved-update.mjs')
await run('forced2')
