import { useLatestHandler } from '@/lib/use-latest-handler'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { agentSessionWriteNoticeText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import { nativeChatNoticeFromError } from '../composer/controls/native-chat-composer-notice'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { completeNativeChatStructuredUserAction } from '../composer/submit/native-chat-structured-user-action'
import type { NativeChatComposerFieldProps } from '../native-chat-composer-field-props'
import { useNativeChatContextUsageSummary } from './use-native-chat-context-usage-summary'

/** The composer's context card: its usage, and Compact where the chat can compact. */
export function useNativeChatContextCard(
  transport: NativeChatStructuredComposerTransport | undefined,
  agent: AgentType
): Pick<NativeChatComposerFieldProps, 'contextUsage' | 'onCompactContext'> {
  const contextUsage = useNativeChatContextUsageSummary(transport)
  // Runs `/compact` as typing it would, but leaves the draft and its attachments in the composer.
  const compact = useLatestHandler((): void => {
    if (!transport) {
      return
    }
    if (transport.sendBlockedReason !== undefined) {
      transport.onError(transport.sendBlockedReason)
      return
    }
    transport.onSubmitted?.()
    const isCurrent = transport.capturePresentation()
    transport.dispatchCommand('/compact').then(
      ({ accepted, error, refusedWhile }) => {
        if (isCurrent()) {
          transport.onError(error, refusedWhile ? { refusedWhile } : undefined)
        }
        if (accepted) {
          completeNativeChatStructuredUserAction(agent, transport, undefined)
        }
      },
      (error: unknown) => {
        if (isCurrent()) {
          const notice = nativeChatNoticeFromError(
            error,
            agentSessionWriteNoticeText(['notDoneCommand'])
          )
          transport.onError(notice.text, { errorText: notice.errorText })
        }
      }
    )
  })
  return {
    contextUsage,
    onCompactContext: transport?.conversationCommands?.includes('compact') ? compact : undefined
  }
}
