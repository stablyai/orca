import type { AppState } from './types'
import { installTerminalParkingInputs } from './terminals/parking/terminal-parking-input-transitions'
import { installPRAutoRefreshCadenceObserver } from './github/refresh/pr-auto-refresh-cadence-observer'
import { installTabGroupScopedStateRetirement } from '@/lib/workspace/tabs/tab-group-scoped-state'
import { installDiffCommentFailureOwnerRetirement } from './slices/diff-comments/diff-comment-failure-owners'
import { installAgentTurnRecentActivity } from './slices/worktrees/session/agent-turn-recent-activity'
import { installCustomAgentRegistryObserver } from './slices/settings/custom-agent-registry-observer'

export type StoreObserverHost = {
  getState: () => AppState
  subscribe: (listener: (state: AppState, previous: AppState) => void) => () => void
}

/** Observers installed once at store creation, before app consumers subscribe; none may wrap `set`. */
export type StoreObserverInstaller = (store: StoreObserverHost) => void

export const STORE_OBSERVER_INSTALLERS: readonly StoreObserverInstaller[] = [
  installTerminalParkingInputs,
  installPRAutoRefreshCadenceObserver,
  installTabGroupScopedStateRetirement,
  installDiffCommentFailureOwnerRetirement,
  installAgentTurnRecentActivity,
  installCustomAgentRegistryObserver
]
