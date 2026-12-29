globalThis.QA_ONLY_CLI = /^(control|terminal)$/
const { run } = await import('../../mail-hold.mjs')
await run('current')
