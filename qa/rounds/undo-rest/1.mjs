globalThis.QA_REST = 150000
const m = await import('../../worktree-move.mjs')
await m.runUndo(false, /^1b? /)
