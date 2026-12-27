globalThis.ONE_BUILD = true
globalThis.CASES = [["control", "ready", "never"], ["one lost", "ready", "lost1"], ["one lost", "cold", "lost1"], ["two lost", "ready", "lost2"], ["two lost", "cold", "lost2"], ["one lost", "stopped", "lost1"], ["two lost", "stopped", "lost2"]]
const { run } = await import('../../moved-update.mjs')
await run('forced2')
