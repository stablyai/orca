import { useCallback } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { moveChatToDone } from '@/lib/workspace/tabs/close/move-chat-to-done'
import { useStructuredChatDoneSupported } from '@/runtime/native-chat/host-capabilities/use-structured-chat-done-support'
import { setStructuredAgentSessionDone } from '@/runtime/native-chat/requests/structured-agent-session-set-done'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type SetCardChatDone = (sessionId: string, done: boolean) => void

/** Moves a workspace's chats in and out of Done; its host's list then redraws the card. Undefined
 *  where the host keeps no Done marks. */
export function useCardChatDone(
  worktreeId: string,
  hostId: ExecutionHostId
): SetCardChatDone | undefined {
  const t = useTranslate()
  const setDone = useCallback<SetCardChatDone>(
    (sessionId, done) => {
      const moved = done
        ? moveChatToDone({ hostId, worktreeId, sessionId }).then(
            (outcome) => outcome === 'done' || outcome === 'cancelled'
          )
        : setStructuredAgentSessionDone(hostId, sessionId, false).then((stillDone) => !stillDone)
      void moved
        .catch(() => false)
        .then((ok) => {
          if (!ok) {
            toast.error(
              t(
                'components.sidebar.closedChats.doneFailed',
                "Couldn't change the chat's Done status"
              )
            )
          }
        })
    },
    [worktreeId, hostId, t]
  )
  return useStructuredChatDoneSupported(hostId) ? setDone : undefined
}
