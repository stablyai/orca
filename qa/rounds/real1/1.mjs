const { aliasFirst } = await import('../../alias-path.mjs')
aliasFirst(false)
const { run } = await import('../../real-home.mjs')
await run()
