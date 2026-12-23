import { useCallback } from 'react'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatContextUsageSummary } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import {
  classifyNativeChatStructuredSubmission,
  dispatchNativeChatStructuredComposerText,
  nativeChatStructuredSendFailureNotice
} from '../composer/submit/native-chat-structured-composer-dispatch'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { completeNativeChatStructuredUserAction } from '../composer/submit/native-chat-structured-user-action'
import { useNativeChatContextUsageSummary } from './use-native-chat-context-usage-summary'

/** The ring's input, and the click that runs the chat's `/compact` without taking or clearing its draft. */
export function useNativeChatContextUsage(
  structuredTransport: NativeChatStructuredComposerTransport | undefined,
  agent: AgentType
): { contextUsage: NativeChatContextUsageSummary | null; onCompact: () => void } {
  const contextUsage = useNativeChatContextUsageSummary(structuredTransport)
  const onCompact = useCallback(() => {
    if (!structuredTransport) {
      return
    }
    // As a typed `/compact`: a held host takes no conversation command, and says why.
    if (structuredTransport.sendBlockedReason !== undefined) {
      structuredTransport.onError(structuredTransport.sendBlockedReason)
      return
    }
    const { hostCommand } = classifyNativeChatStructuredSubmission(
      agent,
      '/compact',
      false,
      structuredTransport
    )
    if (hostCommand) {
      structuredTransport.onSubmitted?.()
    }
    void dispatchNativeChatStructuredComposerText(structuredTransport, '/compact')
      .then(({ accepted, error, refusedWhile, revealsTranscript }) => {
        structuredTransport.onError(error, refusedWhile ? { refusedWhile } : undefined)
        if (!accepted) {
          return
        }
        completeNativeChatStructuredUserAction(
          agent,
          structuredTransport,
          revealsTranscript
            ? (structuredTransport.captureAdmittedReveal?.() ?? structuredTransport.onSubmitted)
            : undefined
        )
      })
      .catch((error: unknown) => {
        const notice = nativeChatStructuredSendFailureNotice(agent, hostCommand, error)
        structuredTransport.onError(notice.text, { errorText: notice.errorText })
      })
  }, [agent, structuredTransport])
  return { contextUsage, onCompact }
}
