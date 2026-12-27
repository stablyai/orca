globalThis.ONE_BUILD = true
globalThis.CASES = [["long 1", "cold", "60000", 360000], ["long 2", "cold", "60000", 360000]]
const { run } = await import('../../moved-update.mjs')
await run('forced2')
