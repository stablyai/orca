import { useAppStore } from '@/store'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'

export function popOutTabById(worktreeId: string, unifiedTabId: string): boolean {
  const state = useAppStore.getState()
  const unified = state.unifiedTabsByWorktree[worktreeId]?.find(
    (candidate) => candidate.id === unifiedTabId
  )
  if (!unified || (unified.contentType !== 'agent-session' && unified.contentType !== 'terminal')) {
    return false
  }
  const executionHostId = structuredAgentSessionOwnerForTab(state, unified) ?? undefined
  const termTab =
    unified.contentType === 'terminal'
      ? state.tabsByWorktree[worktreeId]?.find(
          (candidate) => candidate.id === unified.id || candidate.id === unified.entityId
        )
      : undefined
  const ptyId = termTab?.ptyId ?? undefined
  void window.api?.tabPopout?.open({
    tabId: unified.id,
    worktreeId,
    title: unified.label || (unified.contentType === 'agent-session' ? 'Agent Chat' : 'Terminal'),
    kind: unified.contentType === 'agent-session' ? 'chat' : 'terminal',
    ...(unified.agentSessionAgent ? { agent: unified.agentSessionAgent } : {}),
    ...(executionHostId ? { executionHostId } : {}),
    ...(unified.contentType === 'agent-session' ? { sessionId: unified.entityId } : {}),
    ...(ptyId ? { ptyId } : {})
  })
  return true
}
