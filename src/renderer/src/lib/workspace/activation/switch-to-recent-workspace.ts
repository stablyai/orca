import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { KeybindingActionId } from '#shared/keybindings/types'
import { getExecutionHostIdFromWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { selectPendingCreationShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { getWorktreeIdFromVisitKey } from './worktree-visit-recency'
import { activateAndRevealWorkspace } from './worktree-activation'

type RecentWorkspaceState = Pick<
  AppState,
  | 'lastVisitedAtByWorktreeId'
  | 'activeWorktreeId'
  | 'activeWorkspaceExecutionHostId'
  | 'folderWorkspaces'
  | 'getKnownWorktreeById'
>

export type RecentWorkspaceTarget = { workspaceId: string; executionHostId?: ExecutionHostId }

/** The most recently visited workspace other than the active one, from the same recency Cmd+J's Recent list reads. */
export function findRecentWorkspaceTarget(
  state: RecentWorkspaceState
): RecentWorkspaceTarget | null {
  const byRecency = Object.entries(state.lastVisitedAtByWorktreeId).sort(([, a], [, b]) => b - a)
  for (const [key] of byRecency) {
    const workspaceId = getWorktreeIdFromVisitKey(key)
    const executionHostId = getExecutionHostIdFromWorktreeHostIdentity(key)
    // Bare legacy keys and an unknown active host match on id alone.
    const isActive =
      workspaceId === state.activeWorktreeId &&
      (executionHostId === undefined ||
        state.activeWorkspaceExecutionHostId === null ||
        executionHostId === state.activeWorkspaceExecutionHostId)
    if (isActive || !workspaceExists(state, workspaceId, executionHostId)) {
      continue
    }
    return executionHostId ? { workspaceId, executionHostId } : { workspaceId }
  }
  return null
}

function workspaceExists(
  state: RecentWorkspaceState,
  workspaceId: string,
  executionHostId: ExecutionHostId | undefined
): boolean {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return selectFolderWorkspaces(state).some((folder) => folder.id === scope.folderWorkspaceId)
  }
  return state.getKnownWorktreeById(workspaceId, executionHostId) !== undefined
}

/** Opens the previously used workspace; pressing it again returns, since leaving stamps the workspace left. */
export function switchToRecentWorkspace(state: RecentWorkspaceState): void {
  const target = findRecentWorkspaceTarget(state)
  if (target) {
    activateAndRevealWorkspace(target.workspaceId, {
      navigationIntent: 'user-open',
      ...(target.executionHostId ? { executionHostId: target.executionHostId } : {})
    })
  }
}

/** Shortcut handler: inert while creating a workspace, behind a modal or dialog, or with nothing to switch to. */
export function recentWorkspaceShortcut(
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
): () => boolean {
  return () => {
    const state = useAppStore.getState()
    if (
      selectPendingCreationShown(state) ||
      dialogOpen(state) ||
      !findRecentWorkspaceTarget(state)
    ) {
      return false
    }
    return claim('worktree.switchRecent', () => {
      // A plugin can defer this run; a dialog may have opened in the meantime.
      const current = useAppStore.getState()
      if (!dialogOpen(current)) {
        switchToRecentWorkspace(current)
      }
    })
  }
}

function dialogOpen(state: Pick<AppState, 'activeModal'>): boolean {
  // Locally controlled dialogs don't set activeModal.
  return state.activeModal !== 'none' || hasVisibleOverlay()
}
