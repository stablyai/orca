import type { PendingWorktreeCreation } from './pending-worktree-creation'

export function makePendingWorktreeCreation(
  overrides: Partial<PendingWorktreeCreation> = {}
): PendingWorktreeCreation {
  return {
    creationId: 'c1',
    status: 'creating',
    phase: 'creating',
    loaderVisible: true,
    startedAt: 0,
    indeterminate: false,
    request: {
      repoId: 'repo-1',
      name: 'new',
      setupDecision: 'inherit',
      agent: null,
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null
    },
    ...overrides
  }
}
