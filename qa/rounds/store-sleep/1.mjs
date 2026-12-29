globalThis.MORE = 'sleep'
const { kit } = await import('../../off50.mjs')
const { aliasFirst } = await import('../../alias-path.mjs')
aliasFirst()
const { run } = await import('../../store-close.mjs')
await run(kit)
