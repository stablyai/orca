const { oldKit } = await import('../../off50.mjs')
globalThis.PACKAGED_KIT = oldKit
const { run } = await import('../../dev-server.mjs')
const { join } = await import('node:path')
globalThis.ALIAS = true
const before = globalThis.START_HOOK
globalThis.START_HOOK = (x) => ({ ...(before?.(x) ?? x), PATH: `${join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps')};${process.env.PATH}` })
await run('oldstraight1')
