globalThis.UNDO = true
const { run } = await import('../../file-delete.mjs')
await run(true)
