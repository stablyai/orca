import type { AppState } from '@/store/types'
import { projectChatTabLayouts } from './chat-tab-layout'
import { getChatTabLayouts } from './chat-tab-layout-state'
import { getActiveTabNavOrder } from './order/group-tab-order'

export function getDesktopTabNavOrder(state: AppState, worktreeId: string) {
  const entries = getActiveTabNavOrder(state, worktreeId)
  const { rootByTabId } = projectChatTabLayouts(
    getChatTabLayouts(worktreeId),
    state.unifiedTabsByWorktree[worktreeId] ?? []
  )
  const visible =
    rootByTabId.size === 0
      ? entries
      : entries.filter(
          ({ tabId }) => tabId === undefined || (rootByTabId.get(tabId) ?? tabId) === tabId
        )
  return { visible, rootByTabId }
}
