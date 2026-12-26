globalThis.QA_PROBE = {QA_WMI: '1'}
const { runText } = await import('../../worktree-move.mjs')
await runText()
