import type { AppState } from '@/store/types'
import { readChatTabProjection } from './chat-tab-layout-state'
import { getActiveTabNavOrder } from './order/group-tab-order'

export function getDesktopTabNavOrder(state: AppState, worktreeId: string) {
  const entries = getActiveTabNavOrder(state, worktreeId)
  const { rootByTabId } = readChatTabProjection(
    worktreeId,
    state.unifiedTabsByWorktree[worktreeId] ?? [],
    state
  )
  const visible =
    rootByTabId.size === 0
      ? entries
      : entries.filter(
          ({ tabId }) => tabId === undefined || (rootByTabId.get(tabId) ?? tabId) === tabId
        )
  return { visible, rootByTabId }
}
