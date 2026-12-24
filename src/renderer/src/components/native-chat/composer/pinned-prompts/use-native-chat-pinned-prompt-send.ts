import { useCallback, useRef } from 'react'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import {
  classifyNativeChatStructuredSubmission,
  dispatchNativeChatStructuredComposerText,
  nativeChatStructuredSendFailureNotice
} from '../submit/native-chat-structured-composer-dispatch'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import { completeNativeChatStructuredUserAction } from '../submit/native-chat-structured-user-action'

/** Sends a pinned prompt as if it were typed alone: commands and skills run, a busy agent queues it,
 *  and whatever is in the message box stays there. Never rejects: the chat says what went wrong. */
async function sendPinnedPrompt(
  agent: AgentType,
  transport: NativeChatStructuredComposerTransport,
  prompt: string
): Promise<void> {
  const { hostCommand, interactionPrefix } = classifyNativeChatStructuredSubmission(
    agent,
    prompt,
    false,
    transport
  )
  const reveal = transport.captureAdmittedReveal?.() ?? transport.onSubmitted
  const targetSelection = transport.harnessSwitch?.targetSelection
  try {
    const { accepted, error, refusedWhile, revealsTranscript } =
      await dispatchNativeChatStructuredComposerText(
        transport,
        interactionPrefix?.prompt ?? prompt,
        [],
        [],
        {
          // The message box's draft is the person's own; this message never came from it.
          callerKeepsText: true,
          ...(interactionPrefix ? { interactionModeCommand: interactionPrefix.token } : {}),
          ...(targetSelection ? { targetSelection } : {})
        }
      )
    transport.onError(error, refusedWhile ? { refusedWhile } : undefined)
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
  return useCallback(
    async (prompt) => {
      if (sending.current) {
        return
      }
      if (transport.sendBlockedReason !== undefined) {
        transport.onError(transport.sendBlockedReason)
        return
      }
      sending.current = true
      await sendPinnedPrompt(agent, transport, prompt)
      sending.current = false
    },
    [agent, transport]
  )
}
