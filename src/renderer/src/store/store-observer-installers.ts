import type { ChunkedStoreApi } from './create-chunked-store'
import { invalidateWorkspaceNavigation } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { onWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
import {
  isAutomaticDeselection,
  isAutomaticWorktreeClear,
  subscribeWorktreeDeselectionIntent
} from './workspaces/selection/active-worktree-deselection-intent'
import type { AppState } from './types'
import { installTerminalParkingInputs } from './terminals/parking/terminal-parking-input-transitions'
import { installPRAutoRefreshCadenceObserver } from './github/refresh/pr-auto-refresh-cadence-observer'
import { installTabGroupScopedStateRetirement } from '@/lib/workspace/tabs/tab-group-scoped-state'
import { installDiffCommentFailureOwnerRetirement } from './slices/diff-comments/diff-comment-failure-owners'

export type StoreObserverHost = Pick<ChunkedStoreApi<AppState>, 'getState' | 'subscribe'>

function installWorkspaceNavigationGuard(
  store: Pick<ChunkedStoreApi<AppState>, 'subscribeKeys'>
): void {
  onWorkspaceActivation(invalidateWorkspaceNavigation)
  subscribeWorktreeDeselectionIntent((scope) => {
    if (!scope) {
      invalidateWorkspaceNavigation()
    }
  })
  store.subscribeKeys(
    ['activeView', 'activePendingCreationId', 'worktreeNavHistoryIndex', 'worktreeNavHistory'],
    invalidateWorkspaceNavigation
  )
  store.subscribeKeys(
    ['activeWorkspaceKey', 'activeWorktreeId', 'activeWorkspaceExecutionHostId'],
    (next, prev) => {
      // A removal can drop the row and clear selection in one write or separate writes.
      const selectedSurvivor =
        isAutomaticDeselection() &&
        next.activeWorktreeId !== null &&
        next.activeWorktreeId === prev.activeWorktreeId &&
        next.activeWorkspaceKey === prev.activeWorkspaceKey
      if (!selectedSurvivor && !isAutomaticWorktreeClear(next, prev)) {
        invalidateWorkspaceNavigation()
      }
    }
  )
}

/** Observers installed once at store creation, before app consumers subscribe; none may wrap `set`. */
export type StoreObserverInstaller = (store: ChunkedStoreApi<AppState>) => void

export const STORE_OBSERVER_INSTALLERS: readonly StoreObserverInstaller[] = [
  installWorkspaceNavigationGuard,
  installTerminalParkingInputs,
  installPRAutoRefreshCadenceObserver,
  installTabGroupScopedStateRetirement,
  installDiffCommentFailureOwnerRetirement
]
