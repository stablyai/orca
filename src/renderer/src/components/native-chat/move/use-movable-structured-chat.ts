import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { answersAsTeammateDevice } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group-member-session'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import type { MovableChat } from './native-chat-move-context'

/** Group and worker chats stay where they are, and only the desktop app runs a move. */
export function useMovableStructuredChat({
  pane: { sessionId, target, agent },
  stays
}: {
  pane: Pick<NativeChatStructuredViewProps, 'sessionId' | 'target' | 'agent'>
  stays: boolean
}): MovableChat | null {
  const paneKey = chatPaneKey(sessionId)
  const worker = useAppStoreKey(
    'runtimeAgentOrchestrationByPaneKey',
    (workers) => paneKey in workers
  )
  return useMemo(
    () =>
      stays &&
      !worker &&
      !isBotGroupMemberSession(sessionId) &&
      !isWebClientLocation() &&
      !answersAsTeammateDevice(target)
        ? { sessionId, target, agent }
        : null,
    [agent, sessionId, stays, target, worker]
  )
}
