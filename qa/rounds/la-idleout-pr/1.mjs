globalThis.IDLE = true; globalThis.OPENED = true
const { run } = await import('../../launch-all.mjs')
await run('idleclick')
