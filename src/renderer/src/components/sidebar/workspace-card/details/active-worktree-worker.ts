import { selectWorktreeAgentOrchestrationIndex } from '@/runtime/agent-orchestration/worktree-agent-orchestration-index'
import type { AppState } from '@/store/types'
import {
  hasUnsettledOrchestrationDispatch,
  isRestoredLineage
} from '#shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import {
  getConnectionExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { Worktree } from '#shared/worktree/types'
import type { WorktreeCardActiveWorkerDisplay } from '../metadata/worktree-card-meta-types'

type ActiveWorkerState = Pick<
  AppState,
  | 'agentStatusByPaneKey'
  | 'runtimeAgentOrchestrationByPaneKey'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
>

function paneBelongsToWorktreeOnHost(
  state: ActiveWorkerState,
  paneKey: string,
  worktreeId: string,
  expectedHostId: ExecutionHostId
): boolean {
  const live = state.agentStatusByPaneKey.get(paneKey)
  if (live?.worktreeId) {
    if (live.worktreeId !== worktreeId) {
      return false
    }
    const liveHostId =
      live.mirroredFromHostId ??
      (live.connectionId
        ? getConnectionExecutionHostId(live.connectionId)
        : LOCAL_EXECUTION_HOST_ID)
    if (liveHostId !== expectedHostId) {
      return false
    }
    return true
  }

  const parsed = parsePaneKey(paneKey)
  const unifiedTabs = state.unifiedTabsByWorktree?.[worktreeId]
  if (unifiedTabs) {
    for (const tab of unifiedTabs) {
      const matchesPane =
        (tab.contentType === 'agent-session' &&
          tab.entityId !== undefined &&
          chatPaneKey(tab.entityId) === paneKey) ||
        (parsed !== null && tab.id === parsed.tabId)
      if (!matchesPane) {
        continue
      }
      if (tab.executionHostId && tab.executionHostId !== expectedHostId) {
        return false
      }
      return true
    }
  }

  if (parsed) {
    const terminalTabs = state.tabsByWorktree?.[worktreeId]
    if (terminalTabs?.some((tab) => tab.id === parsed.tabId)) {
      return true
    }
  }

  return false
}

/** Finds live, unsettled dispatched worker(s) running inside `worktree` on its host, never parent coordinators or restored lineage. */
export function findActiveDispatchedWorkerForWorktree(
  state: ActiveWorkerState,
  worktree: Pick<Worktree, 'id' | 'hostId'>,
  repo?: Pick<Repo, 'connectionId' | 'executionHostId'>
): WorktreeCardActiveWorkerDisplay | null {
  const record = selectWorktreeAgentOrchestrationIndex(state).get(worktree.id)
  if (!record) {
    return null
  }
  const expectedHostId = getWorktreeExecutionHostId(worktree, repo)
  let count = 0
  let taskTitle: string | undefined
  let displayName: string | undefined
  for (const [paneKey, context] of Object.entries(record)) {
    if (isRestoredLineage(context) || !hasUnsettledOrchestrationDispatch(context)) {
      continue
    }
    if (!paneBelongsToWorktreeOnHost(state, paneKey, worktree.id, expectedHostId)) {
      continue
    }
    count += 1
    taskTitle ??= context.taskTitle?.trim() || undefined
    displayName ??= context.displayName?.trim() || undefined
  }
  return count > 0 ? { count, taskTitle, displayName } : null
}
