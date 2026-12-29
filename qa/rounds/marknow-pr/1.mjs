globalThis.QA_SEND_NOW = true
globalThis.QA_WATCH_CHAT = true
const { run } = await import('../../start-wake.mjs')
await run('mute-b')
