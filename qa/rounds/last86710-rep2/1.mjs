globalThis.ONE_BUILD = true
globalThis.CASES = [["repeat 5", "cold", "first"], ["repeat 6", "cold", "first"], ["repeat 7", "cold", "first"], ["repeat 8", "cold", "first"]]
const { run } = await import('../../moved-update.mjs')
await run('forced2')
