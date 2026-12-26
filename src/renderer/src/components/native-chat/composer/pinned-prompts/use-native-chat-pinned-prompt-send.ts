import { useCallback, useLayoutEffect, useRef } from 'react'
import { agentSessionWriteNoticeText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import {
  classifyNativeChatStructuredSubmission,
  dispatchNativeChatStructuredComposerText,
  nativeChatStructuredSendFailureNotice
} from '../submit/native-chat-structured-composer-dispatch'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import { completeNativeChatStructuredUserAction } from '../submit/native-chat-structured-user-action'

const notACommand: NativeChatStructuredComposerTransport['dispatchCommand'] = async () => ({
  handled: false,
  accepted: false,
  error: null
})

/** Sends a pinned prompt as if it were typed alone: commands and skills run, a busy agent queues it,
 *  and whatever is in the message box stays there. Never rejects: the chat says what went wrong. */
async function sendPinnedPrompt(
  agent: AgentType,
  transport: NativeChatStructuredComposerTransport,
  prompt: string
): Promise<void> {
  const targetSelection = transport.harnessSwitch?.targetSelection
  // The prompt was saved for the picked agent, so this chat must not read its own commands in it.
  const forPickedAgent = targetSelection !== undefined && targetSelection.agent !== agent
  const { hostCommand, interactionPrefix } = forPickedAgent
    ? { hostCommand: false, interactionPrefix: null }
    : classifyNativeChatStructuredSubmission(agent, prompt, false, transport)
  const reveal = transport.captureAdmittedReveal?.() ?? transport.onSubmitted
  const followUp = transport.sendFollowUp
  let returned = false
  try {
    const { accepted, error, refusedWhile, revealsTranscript } =
      await dispatchNativeChatStructuredComposerText(
        forPickedAgent ? { ...transport, dispatchCommand: notACommand } : transport,
        interactionPrefix?.prompt ?? prompt,
        [],
        [],
        {
          // The message box's draft is the person's own; this message never came from it.
          callerKeepsText: true,
          // One click never cuts into the running turn, even where typed follow-ups steer.
          ...(followUp?.action === 'steer' && followUp.offersChoice
            ? { alternate: true as const }
            : {}),
          // Taken by the chat, then turned away: with the text kept here, nothing else says so.
          onSettled: (outcome) => {
            if (outcome === 'returned') {
              returned = true
              transport.onError(agentSessionWriteNoticeText(['notDoneSend']))
            }
          },
          ...(interactionPrefix ? { interactionModeCommand: interactionPrefix.token } : {}),
          ...(targetSelection ? { targetSelection } : {})
        }
      )
    if (!returned) {
      transport.onError(error, refusedWhile ? { refusedWhile } : undefined)
    }
    if (accepted) {
      completeNativeChatStructuredUserAction(
        agent,
        transport,
        revealsTranscript ? reveal : undefined
      )
    }
  } catch (error) {
    const notice = nativeChatStructuredSendFailureNotice(agent, hostCommand, error)
    transport.onError(notice.text, { errorText: notice.errorText })
  }
}

export function useNativeChatPinnedPromptSend(
  agent: AgentType,
  transport: NativeChatStructuredComposerTransport
): (prompt: string) => Promise<void> {
  const sending = useRef(false)
  const shownSession = useRef(transport.sessionId)
  useLayoutEffect(() => {
    shownSession.current = transport.sessionId
  }, [transport.sessionId])
  return useCallback(
    async (prompt) => {
      // A chat still starting gives its launch the text, which would come back in the draft.
      if (sending.current || transport.sessionPending) {
        return
      }
      if (transport.sendBlockedReason !== undefined) {
        transport.onError(transport.sendBlockedReason)
        return
      }
      sending.current = true
      // Another chat may hold this pane by the answer, and a late report would replace its error.
      const onError: typeof transport.onError = (...report) => {
        if (shownSession.current === transport.sessionId) {
          transport.onError(...report)
        }
      }
      await sendPinnedPrompt(agent, { ...transport, onError }, prompt)
      sending.current = false
    },
    [agent, transport]
  )
}
