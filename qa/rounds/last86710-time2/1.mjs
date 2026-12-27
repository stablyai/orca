globalThis.ONE_BUILD = true
globalThis.CASES = [["control", "cold", "never"], ["timeout", "ready", "timeout"], ["timeout", "cold", "timeout"], ["timeout", "stopped", "timeout"]]
const { run } = await import('../../moved-update.mjs')
await run('forced2')
