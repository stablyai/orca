import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { registerNativeChatClearTarget } from '@/store/native-chat/mounted-composers/native-chat-clear-target'
import { nativeChatStructuredSendFailureNotice } from '../../composer/submit/native-chat-structured-composer-dispatch'
import type { NativeChatStructuredComposerTransport } from '../../composer/submit/native-chat-structured-composer-transport'
import { completeNativeChatStructuredUserAction } from '../../composer/submit/native-chat-structured-user-action'

export type StructuredNativeChatClearActionArgs = {
  rootRef: RefObject<HTMLElement | null>
  isActive: boolean
  composerShown: boolean
  unavailable: boolean
  botFirstScreen: boolean
  agent: AgentType
  canClearConversation: () => boolean
  transport: NativeChatStructuredComposerTransport
}

/** Exposes a structured Native Chat pane's exact `/clear` reset path while focused and eligible. */
export function useStructuredNativeChatClearAction(
  args: StructuredNativeChatClearActionArgs
): void {
  const { rootRef } = args
  const latestRef = useRef(args)
  useLayoutEffect(() => {
    latestRef.current = args
  })

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) {
      return undefined
    }
    const canClear = (): boolean => {
      const current = latestRef.current
      return (
        current.isActive &&
        current.composerShown &&
        !current.unavailable &&
        !current.botFirstScreen &&
        current.transport.sendBlockedReason === undefined &&
        current.transport.conversationCommands?.includes('clear') === true &&
        current.canClearConversation()
      )
    }
    const clear = (): boolean => {
      if (!canClear()) {
        return false
      }
      const { agent, transport } = latestRef.current
      transport.onSubmitted?.()
      const isCurrent = transport.capturePresentation()
      void transport
        .dispatchCommand('/clear')
        .then(({ accepted, error, refusedWhile }) => {
          if (isCurrent()) {
            transport.onError(error, refusedWhile ? { refusedWhile } : undefined)
          }
          if (accepted) {
            completeNativeChatStructuredUserAction(agent, transport, undefined)
          }
        })
        .catch((error: unknown) => {
          if (!isCurrent()) {
            return
          }
          const notice = nativeChatStructuredSendFailureNotice(agent, true, error)
          transport.onError(notice.text, { errorText: notice.errorText })
        })
      return true
    }
    return registerNativeChatClearTarget(root, { canClear, clear })
  }, [rootRef])
}
