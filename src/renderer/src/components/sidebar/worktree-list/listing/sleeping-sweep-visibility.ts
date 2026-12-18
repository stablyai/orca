import type { AppState } from '@/store/types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { isSleepingSweepExempt } from '../../../../../../shared/workspace-view/workspace-row-filters'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import {
  getWorktreeIdsWithLiveAgent,
  isInactiveWorkspace
} from '@/lib/workspace/activity/worktree-activity-state'
import { getWorktreeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import {
  getVisibleWorktreeBrowserActivityTabs,
  getVisibleWorktreeTerminalActivityTabs,
  getWorktreeIdsWithStructuredChat
} from './visible-worktree-activity-inputs'

/** Whether a row reads as asleep, from the same activity inputs and agent clock as the sidebar; exempt ids read awake. */
export function createWorkspaceAsleepCheck(
  state: AppState,
  exemptWorktreeIds?: ReadonlySet<string>
): (worktree: Worktree) => boolean {
  const tabsByWorktree = getVisibleWorktreeTerminalActivityTabs(state.tabsByWorktree)
  const browserTabsByWorktree = getVisibleWorktreeBrowserActivityTabs(state.browserTabsByWorktree)
  const liveAgentWorktrees = getWorktreeIdsWithLiveAgent(
    state.agentStatusByPaneKey,
    tabsByWorktree,
    getAgentStatusEpochNow(state.agentStatusEpoch),
    state.ptyIdsByTabId
  )
  const structuredChatWorktrees = getWorktreeIdsWithStructuredChat(
    state.unifiedTabsByWorktree,
    state.structuredChatSleptAtByPaneKey
  )
  return (worktree) =>
    exemptWorktreeIds?.has(worktree.id) !== true &&
    isInactiveWorkspace(
      worktree.id,
      tabsByWorktree,
      state.ptyIdsByTabId,
      browserTabsByWorktree,
      liveAgentWorktrees,
      structuredChatWorktrees
    )
}

/** Whether "Hide sleeping" drops a row: asleep, owned by this window, and not the exempt default-branch checkout. */
export function createSleepingSweepHiddenCheck(state: AppState): (worktree: Worktree) => boolean {
  const isAsleep = createWorkspaceAsleepCheck(state)
  const repoMap = getIndexedRepoMap(state.repos)
  return (worktree) => {
    const resolvedHostId = getWorktreeExecutionHostId(worktree, repoMap.get(worktree.repoId))
    return (
      getWorkspaceMarkerWindowKey(worktree.id, resolvedHostId) === null &&
      !isSleepingSweepExempt(worktree.isMainWorktree, state.alwaysShowDefaultBranchWorkspace) &&
      isAsleep(worktree)
    )
  }
}
