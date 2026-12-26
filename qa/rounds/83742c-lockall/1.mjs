globalThis.QA_PROBE = {}
const { runText } = await import('../../worktree-move.mjs')
await runText({ lock: 'none' })
