globalThis.NEVER_OPENED = true
const { run } = await import('../../release.mjs')
await run('strip')
