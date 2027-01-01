import { useContext, useMemo } from 'react'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group-member-session'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { NativeChatMoveHostsContext, type MovableChat } from './native-chat-move-context'

/** Group chats stay where they are, and only the desktop app runs a move. */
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
  return useMemo(
    () => (eligible ? { sessionId, target, agent } : null),
    [agent, sessionId, eligible, target]
  )
}
