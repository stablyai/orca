const { oldKit } = await import('../../off50.mjs')
globalThis.PACKAGED_KIT = oldKit
const { run } = await import('../../dev-server.mjs')
await run('oldstraight1')
