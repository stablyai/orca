const { pairKit } = await import('../../off50.mjs')
globalThis.PACKAGED_KIT = pairKit
const { run } = await import('../../dev-server.mjs')
await run('oldupdate1')
