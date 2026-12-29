const { kit } = await import('../../off50.mjs')
globalThis.PACKAGED_KIT = kit
const { run } = await import('../../dev-server.mjs')
const { aliasFirst } = await import('../../alias-path.mjs')
aliasFirst()
await run('main')
