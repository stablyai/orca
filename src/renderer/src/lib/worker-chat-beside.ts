import type { AppState } from '@/store/types'
import { isStructuredTab } from '#shared/agent-session/view/structured-agent-session-tab'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'

export type WorkerChatTab = Tab & { agentSessionAgent: NonNullable<Tab['agentSessionAgent']> }

/** The worker's open chat tab, if the panel can show it; null for a terminal, a closed tab, a worker on
 *  another computer, or a chat already on screen, since one chat must not mount twice. */
export function selectWorkerChatBeside(
  state: Pick<AppState, 'unifiedTabsByWorktree' | 'groupsByWorktree' | 'activeWorktreeId'>,
  worker: Pick<OrchestrationSessionWorker, 'chatSessionId' | 'worktreeId' | 'host'> | undefined
): WorkerChatTab | null {
  if (!worker?.chatSessionId || !worker.worktreeId || worker.host === 'remote') {
    return null
  }
  const { chatSessionId, worktreeId } = worker
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
    (entry): entry is WorkerChatTab => isStructuredTab(entry) && entry.entityId === chatSessionId
  )
  const onScreen =
    tab !== undefined &&
    state.activeWorktreeId === worktreeId &&
    state.groupsByWorktree[worktreeId]?.some((group) => group.activeTabId === tab.id)
  return tab && !onScreen ? tab : null
}
