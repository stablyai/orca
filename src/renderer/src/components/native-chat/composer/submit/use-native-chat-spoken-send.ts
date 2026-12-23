import { useCallback } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { completeNativeChatStructuredUserAction } from './native-chat-structured-user-action'
import { dispatchNativeChatStructuredComposerText } from './native-chat-structured-composer-dispatch'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'

export type NativeChatVoiceCallSource = {
  messages: readonly NativeChatMessage[]
  send: (words: string) => Promise<boolean>
}

/** Sends words that were spoken rather than typed, leaving the draft and its attachments alone. */
export function useNativeChatSpokenSend({
  agent,
  disabled,
  structuredTransport,
  sendPty
}: {
  /** Unset only where no call is offered. */
  agent: AgentType | undefined
  disabled: boolean
  structuredTransport?: NativeChatStructuredComposerTransport
  sendPty: (spoken: { text: string; imagePaths: string[]; spoken: true }) => boolean | void
}): (messages: readonly NativeChatMessage[] | undefined) => NativeChatVoiceCallSource | undefined {
  const send = useCallback(
    async (words: string) => {
      if (disabled) {
        return false
      }
      if (!structuredTransport) {
        return sendPty({ text: words, imagePaths: [], spoken: true }) === true
      }
      if (structuredTransport.sendBlockedReason !== undefined) {
        structuredTransport.onError(structuredTransport.sendBlockedReason)
        return false
      }
      const reveal =
        structuredTransport.captureAdmittedReveal?.() ?? structuredTransport.onSubmitted
      const { accepted, error, refusedWhile, revealsTranscript } =
        await dispatchNativeChatStructuredComposerText(structuredTransport, words)
      structuredTransport.onError(error, refusedWhile ? { refusedWhile } : undefined)
      if (accepted && agent) {
        completeNativeChatStructuredUserAction(
          agent,
          structuredTransport,
          revealsTranscript ? reveal : undefined
        )
      }
      return accepted
    },
    [agent, disabled, structuredTransport, sendPty]
  )
  return useCallback((messages) => messages && { messages, send }, [send])
}
