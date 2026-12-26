globalThis.QA_PROBE = {}
const { runText } = await import('../../worktree-move.mjs')
await runText({ offline: false, stop: false })
