const m = await import('../../worktree-move.mjs')
await m.runUndo(true, /^[67] /)
