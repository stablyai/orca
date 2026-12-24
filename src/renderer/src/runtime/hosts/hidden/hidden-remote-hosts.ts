import {
  getHiddenExecutionHostIdSet,
  isExecutionHostHidden,
  toggleHiddenExecutionHostIds
} from '../../../../../shared/execution-host/hidden-remote-hosts'
import { readHiddenExecutionHostIdSet, isHostHiddenInState } from './read-hidden-remote-hosts'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { readRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { mayBePickedAutomatically } from '@/lib/workspace/activation/automatic-workspace-pick'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'

export { readHiddenExecutionHostIdSet, isHostHiddenInState }

function collectVisibleSuccessorWorkspaces(
  state: AppState,
  departedId: string,
  hiddenHostIds: ReadonlySet<ExecutionHostId>
): { id: string; hostId: ExecutionHostId }[] {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const repoMap = new Map(state.repos.map((repo) => [repo.id, repo]))
  const lastVisited = state.lastVisitedAtByWorktreeId
  const worktreeCandidates: { id: string; hostId: ExecutionHostId; isMainWorktree?: boolean }[] = []
  for (const worktree of Object.values(worktreesByRepo).flat()) {
    if (worktree.id === departedId || worktree.isArchived) {
      continue
    }
    const repo = repoMap.get(worktree.repoId)
    const hostId = getWorktreeExecutionHostId(worktree, repo, LOCAL_EXECUTION_HOST_ID)
    if (
      isExecutionHostHidden(hostId, hiddenHostIds) ||
      !mayBePickedAutomatically(state, worktree) ||
      !isWorkspaceOwnedByThisWindow(worktree.id, hostId)
    ) {
      continue
    }
    worktreeCandidates.push({ id: worktree.id, hostId, isMainWorktree: worktree.isMainWorktree })
  }
  worktreeCandidates.sort((a, b) => {
    const timeDiff =
      (getWorktreeVisitTimestamp(lastVisited, b) ?? 0) -
      (getWorktreeVisitTimestamp(lastVisited, a) ?? 0)
    if (timeDiff !== 0) {
      return timeDiff
    }
    return Number(Boolean(a.isMainWorktree)) - Number(Boolean(b.isMainWorktree))
  })
  const candidates: { id: string; hostId: ExecutionHostId }[] = worktreeCandidates.map(
    ({ id, hostId }) => ({ id, hostId })
  )
  const projectGroupById = new Map(state.projectGroups.map((group) => [group.id, group]))
  for (const folder of selectFolderWorkspaces(state)) {
    if (folder.isArchived) {
      continue
    }
    const key = folderWorkspaceKey(folder.id)
    const group = projectGroupById.get(folder.projectGroupId)
    const hostId = getRepoExecutionHostId({
      executionHostId: folder.executionHostId ?? group?.executionHostId,
      connectionId: folder.connectionId ?? group?.connectionId
    })
    if (
      key !== departedId &&
      !isExecutionHostHidden(hostId, hiddenHostIds) &&
      isWorkspaceOwnedByThisWindow(key, hostId)
    ) {
      candidates.push({ id: key, hostId })
    }
  }
  return candidates
}

/**
 * If the window's active workspace belongs to a hidden remote host, smoothly move to a visible
 * workspace or clear the active workspace so the user never lands on a broken or hidden view.
 */
export function reconcileActiveWorkspaceForHiddenHosts(
  state: AppState = useAppStore.getState(),
  hiddenHostIds: ReadonlySet<ExecutionHostId> = readHiddenExecutionHostIdSet(state)
): void {
  if (hiddenHostIds.size === 0) {
    return
  }
  const activeId = state.activeWorktreeId
  if (!activeId) {
    return
  }
  const activeHostId =
    state.activeWorkspaceExecutionHostId ?? getResolvedExecutionHostIdForWorktree(state, activeId)
  if (!isExecutionHostHidden(activeHostId, hiddenHostIds)) {
    return
  }
  for (const successor of collectVisibleSuccessorWorkspaces(state, activeId, hiddenHostIds)) {
    const activated = activateAndRevealWorkspace(successor.id, {
      executionHostId: successor.hostId,
      revealInSidebar: false
    })
    if (activated) {
      return
    }
  }
  state.setActiveWorktree(null)
}

// Serialize rapid hide/show toggles so concurrent callers never overwrite each other's writes.
let pendingHiddenHostMutation: Promise<void> = Promise.resolve()

/** Persist hiding or re-enabling a remote host on this client and immediately reconcile active selection. */
export function setRemoteHostHidden(hostId: ExecutionHostId, hidden: boolean): Promise<boolean> {
  const run = async (): Promise<boolean> => {
    const state = useAppStore.getState()
    const nextIds = toggleHiddenExecutionHostIds(
      state.settings?.hiddenExecutionHostIds,
      hostId,
      hidden,
      state.runtimeEnvironments
    )
    await state.updateSettingsOrThrow({ hiddenExecutionHostIds: nextIds })
    if (hidden) {
      const nextState = useAppStore.getState()
      const hiddenHostIds = getHiddenExecutionHostIdSet(
        { hiddenExecutionHostIds: nextIds },
        {
          runtimeEnvironments: nextState.runtimeEnvironments,
          relayedWslHosts: readRelayedWslHosts()
        }
      )
      reconcileActiveWorkspaceForHiddenHosts(nextState, hiddenHostIds)
    }
    return true
  }
  const result = pendingHiddenHostMutation.then(run, run)
  pendingHiddenHostMutation = result.then(
    () => undefined,
    () => undefined
  )
  return result
}
