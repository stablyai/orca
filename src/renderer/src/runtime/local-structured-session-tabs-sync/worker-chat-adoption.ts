import type { WorkerChatPlacement } from '../../../../shared/orchestration/workers/worker-tab-placement'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { resolveWorkerTabPlacement } from '../../lib/worker-tab-placement'
import { emptySplitGroup, insertSplitGroup } from '../../store/slices/tabs/tabs-group-actions'
import type { WebSessionTabsSyncState } from '../web-session-tabs-sync/state'

export function adoptNewWorkerChat(
  state: WebSessionTabsSyncState,
  layout: Parameters<typeof insertSplitGroup>[0],
  tab: { id: string },
  notice: WorkerChatPlacement
) {
  const worktreeId = notice.worktreeId
  const currentTabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  if (currentTabs.some((existing) => existing.id === tab.id)) {
    return null
  }
  const target = resolveWorkerTabPlacement(
    notice.placement,
    layout.layoutByWorktree[worktreeId],
    layout.groupsByWorktree[worktreeId] ?? [],
    currentTabs,
    state.terminalLayoutsByTabId
  )
  if (!target) {
    return null
  }
  if ('targetGroupId' in target) {
    return { groupId: target.targetGroupId, layout }
  }
  const group = emptySplitGroup(worktreeId, createNonSecureContextUuid())
  return { groupId: group.id, layout: insertSplitGroup(layout, worktreeId, target.split, group) }
}
