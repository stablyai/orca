import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type ChatTabRef = { worktreeId: string; unifiedTabId: string; sessionId: string }

/** The host that owns the tab's chat now, or null when none is known. */
export function readChatTabOwner({ worktreeId, unifiedTabId }: ChatTabRef): ExecutionHostId | null {
  const state = useAppStore.getState()
  const tab = state.unifiedTabsByWorktree[worktreeId]?.find(
    (candidate) => candidate.id === unifiedTabId
  )
  return tab ? structuredAgentSessionOwnerForTab(state, tab) : null
}
