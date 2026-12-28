import { useAppStore } from '@/store/index'
import { getStructuredAgentSessionTabs } from '../tab-inventory/structured-agent-session-tabs'
import { structuredAgentSessionTargetForTab } from '../session-ownership/structured-agent-session-owner'
import { peekStructuredReadSnapshot } from './structured-agent-session-read-owner-registry'
import { desktopChatMessages } from '#shared/agent-conversations/desktop-chat-messages'
import type {
  DesktopChatRequest,
  DesktopChatRow
} from '#shared/agent-conversations/desktop-chat-snapshot'

export function desktopChatSnapshot(request: DesktopChatRequest): DesktopChatRow[] {
  const state = useAppStore.getState()
  const host = state.runtimeEnvironments.find(
    (environment) => environment.id === request.environmentId
  )
  if (!host || (host.pairingRevision ?? host.createdAt) !== request.pairingRevision) {
    return []
  }
  const agents: DesktopChatRow[] = []
  for (const tab of getStructuredAgentSessionTabs(state.unifiedTabsByWorktree)) {
    if (request.sessionId && tab.entityId !== request.sessionId) {
      continue
    }
    const target = structuredAgentSessionTargetForTab(state, tab)
    if (target?.kind !== 'environment' || target.environmentId !== host.id) {
      continue
    }
    const cached = peekStructuredReadSnapshot(tab.entityId, target)?.state
    const cursor =
      cached?.epoch && cached.epoch === cached.cursor?.epoch && !cached.readRefusal
        ? cached.cursor
        : null
    const entries =
      cached && cursor ? desktopChatMessages(cached, request.sessionId ? request.limit : 1) : []
    agents.push({
      orcaSessionId: tab.entityId,
      worktreeId: tab.worktreeId,
      agent: tab.agentSessionAgent ?? null,
      readable: entries.length > 0,
      cursor,
      ...(request.sessionId ? { entries } : {})
    })
  }
  return agents
}
