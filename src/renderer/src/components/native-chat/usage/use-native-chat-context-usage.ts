import { useCallback, useMemo } from 'react'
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
  agent: AgentType,
  unavailableHint: string | undefined
): { contextUsage: NativeChatContextUsageSummary | null; onCompact: (() => void) | undefined } {
  const contextUsage = useNativeChatContextUsageSummary(structuredTransport)
  // A room's host reads a command's recipient from its text, so an unaddressed one could compact another bot.
  const command = useMemo(() => {
    if (!structuredTransport?.addressReply) {
      return { text: '/compact' }
    }
    const botId = structuredTransport.contextUsageBotId
    const addressed =
      botId === undefined ? null : structuredTransport.addressReply('/compact', botId)
    return addressed === null || 'error' in addressed ? null : addressed
  }, [structuredTransport])
  const onCompact = useCallback(() => {
    if (!structuredTransport || command === null) {
      return
    }
    // As a typed `/compact`: a held host takes no conversation command, and says why.
    if (structuredTransport.sendBlockedReason !== undefined) {
      structuredTransport.onError(structuredTransport.sendBlockedReason)
      return
    }
    const isCurrent = structuredTransport.capturePresentation()
    const revealAdmitted =
      structuredTransport.captureAdmittedReveal?.() ?? structuredTransport.onSubmitted
    // Classified as typed, before the room's address: `@Name /compact` reads as words, not a command.
    const { hostCommand } = classifyNativeChatStructuredSubmission(
      agent,
      '/compact',
      false,
      structuredTransport
    )
    if (hostCommand) {
      structuredTransport.onSubmitted?.()
    }
    const targetSelection = structuredTransport.harnessSwitch?.targetSelection
    void dispatchNativeChatStructuredComposerText(
      structuredTransport,
      command.text,
      [],
      [],
      targetSelection ? { targetSelection } : {}
    )
      .then(({ accepted, error, refusedWhile, revealsTranscript }) => {
        // A completion that lands after the slot shows another chat must not write into its notice.
        if (isCurrent()) {
          structuredTransport.onError(error, refusedWhile ? { refusedWhile } : undefined)
        }
        if (!accepted) {
          return
        }
        completeNativeChatStructuredUserAction(
          agent,
          structuredTransport,
          revealsTranscript ? revealAdmitted : undefined
        )
      })
      .catch((error: unknown) => {
        if (!isCurrent()) {
          return
        }
        const notice = nativeChatStructuredSendFailureNotice(agent, hostCommand, error)
        structuredTransport.onError(notice.text, { errorText: notice.errorText })
      })
  }, [agent, command, structuredTransport])
  // A composer that cannot send shows the readout only, so its ring names no action either.
  return {
    contextUsage,
    onCompact: command === null || unavailableHint !== undefined ? undefined : onCompact
  }
}
