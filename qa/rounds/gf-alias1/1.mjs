const { run } = await import('../../dev-server.mjs')
const { aliasFirst } = await import('../../alias-path.mjs')
aliasFirst()
await run('fixstraight1')
