import { legacyStructuredChatRenameOwner } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type ChatTabRef = { worktreeId: string; unifiedTabId: string; sessionId: string }

/** The host recorded as owning the tab's chat; null for a guess, which could delete on the wrong host. */
export function readChatTabOwner({ worktreeId, unifiedTabId }: ChatTabRef): ExecutionHostId | null {
  const state = useAppStore.getState()
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
    (candidate) => candidate.id === unifiedTabId
  )
  return tab ? legacyStructuredChatRenameOwner(state, tab) : null
}
