const { oldKit } = await import('../../off50.mjs')
globalThis.PACKAGED_KIT = oldKit
const { run } = await import('../../dev-server.mjs')
const { aliasFirst } = await import('../../alias-path.mjs')
aliasFirst()
await run('oldstraight1')
