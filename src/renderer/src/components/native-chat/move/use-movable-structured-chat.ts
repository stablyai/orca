import { useContext, useMemo } from 'react'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group-member-session'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { NativeChatMoveHostsContext, type MovableChat } from './native-chat-move-context'

/** Group and worker chats stay where they are, and only the desktop app runs a move. */
export function useMovableStructuredChat({
  pane: { sessionId, target, agent },
  stays
}: {
  pane: Pick<NativeChatStructuredViewProps, 'sessionId' | 'target' | 'agent'>
  stays: boolean
}): MovableChat | null {
  const hosts = useContext(NativeChatMoveHostsContext)
  const eligible =
    stays &&
    hosts.size > 0 &&
    (target.kind !== 'environment' || hosts.has(target.environmentId)) &&
    !isBotGroupMemberSession(sessionId)
  const worker = useAppStoreEntry(
    'runtimeAgentOrchestrationByPaneKey',
    eligible ? chatPaneKey(sessionId) : null
  )
  return useMemo(
    () => (eligible && !worker ? { sessionId, target, agent } : null),
    [agent, sessionId, eligible, target, worker]
  )
}
