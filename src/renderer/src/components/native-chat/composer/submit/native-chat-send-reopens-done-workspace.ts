import { useAppStore } from '@/store'
import { selectOwnWorkspaceStatusesForHost } from '@/store/workspaces/status/host-workspace-status-columns'
import { workspaceStatusAfterChatSend } from '../../../../../../shared/workspace/status/workspace-status-reopen-on-send'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { findNativeChatTabOwnerWorktreeId } from '@/lib/agent-session/tab-identity/native-chat-tab-owner'

type ReopenOwner =
  | { terminalTabId: string }
  | {
      worktreeId: string | undefined
      runtime: 'local' | 'remote'
      runtimeEnvironmentId?: string | null
    }

/** Sending a message in a Done workspace resumes work there, so its card moves back to In progress. */
export function reopenDoneWorkspaceOnChatSend(owner: ReopenOwner): void {
  const state = useAppStore.getState()
  let worktreeId: string | null | undefined
  let hostId: ExecutionHostId | null | undefined
  if ('terminalTabId' in owner) {
    worktreeId = findNativeChatTabOwnerWorktreeId(state, owner.terminalTabId)
    // The tab's own host: a local and a remote workspace may share an id.
    hostId = parseExecutionHostId(
      worktreeId
        ? state.unifiedTabsByWorktree[worktreeId]?.find(
            (entry) => entry.contentType === 'terminal' && entry.entityId === owner.terminalTabId
          )?.executionHostId
        : undefined
    )?.id
  } else {
    worktreeId = owner.worktreeId
    hostId =
      owner.runtime === 'local'
        ? 'local'
        : owner.runtimeEnvironmentId
          ? toRuntimeExecutionHostId(owner.runtimeEnvironmentId)
          : undefined
  }
  const worktree = worktreeId
    ? state.getKnownWorktreeById(worktreeId, hostId ?? undefined)
    : undefined
  if (!worktree || !('workspaceStatus' in worktree)) {
    return
  }
  // Both the Done check and the In progress column come from the host that stores the status.
  const next = workspaceStatusAfterChatSend(
    worktree,
    selectOwnWorkspaceStatusesForHost(state, worktree)
  )
  if (!next) {
    return
  }
  void state.updateWorktreeMeta(
    worktree.id,
    { workspaceStatus: next },
    { executionHostId: worktree.hostId ?? 'local' }
  )
}
