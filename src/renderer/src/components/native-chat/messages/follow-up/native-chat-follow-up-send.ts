import { createContext, useLayoutEffect, useMemo, useRef } from 'react'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { completeNativeChatStructuredUserAction } from '../../composer/submit/native-chat-structured-user-action'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'

/** Sends text from inside the transcript as the user's own visible message. Callers gate it on a real gesture. */
export type NativeChatFollowUpSend = {
  sessionId: string
  /** Resolves false when the chat refused it; never throws. */
  send: (text: string) => Promise<boolean>
}

/** Null where a transcript can't send into its chat: subagent sheets, group rooms, terminal chats. */
export const NativeChatFollowUpSendContext = createContext<NativeChatFollowUpSend | null>(null)

export function useNativeChatFollowUpSend(
  transport: NativeChatStructuredComposerTransport,
  agent: AgentType
): NativeChatFollowUpSend {
  const latest = useRef(transport)
  useLayoutEffect(() => {
    latest.current = transport
  }, [transport])
  const { sessionId } = transport
  return useMemo(
    () => ({
      sessionId,
      send: async (text) => {
        const current = latest.current
        try {
          // Under the user's follow-up setting: queued or steered while a turn runs, as a composer send.
          const admission = await current.send(text, [])
          if (admission === false) {
            return false
          }
          completeNativeChatStructuredUserAction(
            agent,
            current,
            admission === true ? current.onSubmitted : undefined
          )
          return true
        } catch {
          return false
        }
      }
    }),
    [agent, sessionId]
  )
}
