import { createContext, useLayoutEffect, useMemo, useRef } from 'react'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { completeNativeChatStructuredUserAction } from '../../composer/submit/native-chat-structured-user-action'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import type { StructuredAgentSessionSendOutcome } from '../../session/structured/delivery/structured-agent-session-send-runtime'

/** Sends text from inside the transcript as the user's own visible message. Callers gate it on a real gesture. */
export type NativeChatFollowUpSend = {
  sessionId: string
  /** Resolves once the chat has it (sent, queued, or awaiting confirmation) or false when refused; never throws. */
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
        let created = false
        let settle: (outcome: StructuredAgentSessionSendOutcome) => void = () => {}
        const settled = new Promise<StructuredAgentSessionSendOutcome>((resolve) => {
          settle = resolve
        })
        try {
          // Under the user's follow-up setting: queued or steered while a turn runs, as a composer send.
          // The caller keeps refused text, so it never lands in the user's draft.
          const admission = await current.send(text, [], {
            callerKeepsText: true,
            onCreated: () => {
              created = true
            },
            onSettled: settle
          })
          if (admission === false) {
            return false
          }
          completeNativeChatStructuredUserAction(
            agent,
            current,
            admission === true ? current.onSubmitted : undefined
          )
          // A queued card waits for the turn; a send made outside the slot has nothing to settle.
          if (admission === 'queued' || !created) {
            return true
          }
          // Unconfirmed stays on screen as Orca's to resolve, so it counts as taken: no duplicate.
          const outcome = await settled
          return outcome === 'recorded' || outcome === 'unconfirmed'
        } catch {
          return false
        }
      }
    }),
    [agent, sessionId]
  )
}
