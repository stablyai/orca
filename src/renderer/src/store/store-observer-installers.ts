import type { ChunkedStoreApi } from './create-chunked-store'
import { invalidateWorkspaceNavigation } from '@/lib/workspace/activation/deferred-workspace-navigation'
import { onWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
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
  store.subscribeKeys(
    [
      'activeView',
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'activePendingCreationId',
      'worktreeNavHistoryIndex',
      'worktreeNavHistory'
    ],
    invalidateWorkspaceNavigation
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
