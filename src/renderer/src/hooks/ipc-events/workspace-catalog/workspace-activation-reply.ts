import type { WorkspaceActivationReply } from '../../../../../shared/window-ownership/workspace-activation-result'
import type { WorkspaceActivationOutcome } from '@/lib/workspace/activation/worktree-activation-outcome'

export function workspaceActivationReply(
  outcome: WorkspaceActivationOutcome | null
): WorkspaceActivationReply {
  if (!outcome) {
    return { ok: false, reason: 'unavailable' }
  }
  if ('opened' in outcome) {
    return { ok: true }
  }
  return { ok: false, reason: outcome.refused.reason }
}

export function replyWorkspaceActivation(
  requestId: string | undefined,
  outcome: WorkspaceActivationOutcome | null
): void {
  if (!requestId || typeof window === 'undefined') {
    return
  }
  window.api?.ui?.replyActivateWorktree?.({
    requestId,
    result: workspaceActivationReply(outcome)
  })
}
