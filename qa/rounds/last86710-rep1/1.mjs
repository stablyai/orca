globalThis.ONE_BUILD = true
globalThis.CASES = [["repeat 1", "cold", "first"], ["repeat 2", "cold", "first"], ["repeat 3", "cold", "first"], ["repeat 4", "cold", "first"]]
const { run } = await import('../../moved-update.mjs')
await run('forced2')
