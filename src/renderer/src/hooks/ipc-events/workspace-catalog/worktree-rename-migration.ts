import { transitionLaunchDrafts } from '@/components/native-chat/drafts/native-chat-launch-draft-transition'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { captureWorkspaceSelection } from '@/lib/workspace/ownership/active-workspace-host'
import { useAppStore } from '../../../store/index'

const WORKTREE_RENAME_PURGE_GRACE_MS = 20_000

export const recentlyRenamedWorktreeIdExpiry = new Map<string, number>()

export type PendingWorktreeRenameSelection = {
  renamedWasActive: boolean
  selectionBeforeRename: ReturnType<typeof captureWorkspaceSelection>
}

export function applyWorktreeRenameMigration(
  pendingRenameSelections: Map<string, PendingWorktreeRenameSelection>,
  repoId: string,
  renamed: { oldWorktreeId: string; newWorktreeId: string },
  options?: { forceLocalOwner?: boolean; executionHostId?: ExecutionHostId }
): void {
  const state = useAppStore.getState()
  pendingRenameSelections.set(renamed.newWorktreeId, {
    renamedWasActive: state.activeWorktreeId === renamed.oldWorktreeId,
    selectionBeforeRename: captureWorkspaceSelection(state)
  })
  const owners = new Set(
    state.repos
      .filter(
        (repo) =>
          repo.id === repoId &&
          (!options?.forceLocalOwner || !getRepoExecutionHostId(repo).startsWith('runtime:'))
      )
      .map(getRepoExecutionHostId)
  )
  const owner = options?.executionHostId ?? (owners.size === 1 ? [...owners][0] : undefined)
  if (owner) {
    transitionLaunchDrafts((source) =>
      source.executionHostId === owner && source.workspaceId === renamed.oldWorktreeId
        ? { executionHostId: owner, workspaceId: renamed.newWorktreeId }
        : undefined
    )
  }
  // Shield both ids from the deletion diff across the rename's event burst — the worktree list lags the on-disk move.
  const expiry = Date.now() + WORKTREE_RENAME_PURGE_GRACE_MS
  recentlyRenamedWorktreeIdExpiry.set(renamed.oldWorktreeId, expiry)
  recentlyRenamedWorktreeIdExpiry.set(renamed.newWorktreeId, expiry)
  state.migrateWorktreeIdentity(renamed.oldWorktreeId, renamed.newWorktreeId)
}
