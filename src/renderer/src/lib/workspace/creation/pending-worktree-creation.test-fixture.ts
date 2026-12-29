import type { PendingWorktreeCreation } from './pending-worktree-creation'

/** A creation whose surface shows over the active workspace. */
export function makeVisiblePendingWorktreeCreation(creationId: string): PendingWorktreeCreation {
  return {
    creationId,
    phase: 'creating',
    status: 'creating',
    startedAt: 1,
    indeterminate: false,
    loaderVisible: true,
    request: {
      agent: 'codex',
      repoId: 'repo',
      name: 'New',
      setupDecision: 'skip',
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null
    }
  }
}
