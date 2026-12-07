import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import {
  isRuntimeOwnedSshTargetId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { WorkspaceCleanupCandidate } from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { resolveWorkspaceCleanupRemovalHostId } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'
import {
  resolveWorktreeOperationRouteForHost,
  type WorktreeOperationRouteState
} from '@/lib/workspace/ownership/worktree-operation-route'
import { resolveSshWorkspaceForget } from '@/components/sidebar/workspace-actions/deletion/ssh-workspace-forget-resolution'

export type WorkspaceCleanupForgetEligibilityState = WorktreeOperationRouteState & {
  sshTargetLabels: ReadonlyMap<string, string>
}

/** Only desktop-owned, non-hub SSH workspaces support local metadata forgetting; paired servers own their own catalog. */
export function canForgetWorkspaceCleanupCandidateLocally(
  candidate: Pick<
    WorkspaceCleanupCandidate,
    'worktreeId' | 'blockers' | 'connectionId' | 'executionHostId'
  >,
  state?: WorkspaceCleanupForgetEligibilityState
): boolean {
  if (!candidate.blockers.includes('ssh-disconnected') || isPairedWebClientWindow()) {
    return false
  }
  const host = parseExecutionHostId(resolveWorkspaceCleanupRemovalHostId(candidate))
  if (host?.kind !== 'ssh' || isRuntimeOwnedSshTargetId(host.targetId)) {
    return false
  }
  if (!state) {
    return true
  }
  return (
    resolveSshWorkspaceForget({
      route: resolveWorktreeOperationRouteForHost(state, candidate.worktreeId, host.id),
      sshTargetLabels: state.sshTargetLabels
    }).kind !== 'not-ssh'
  )
}
