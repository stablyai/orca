globalThis.EDIT = true
const { run } = await import('../../add-on-host.mjs')
await run('wslhost')
