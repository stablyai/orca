import { useCallback, useLayoutEffect, type RefObject } from 'react'
import { useMobileNativeChatOfflineQueue } from './use-mobile-native-chat-offline-sends'
import type { MobileNativeChatSendProps } from '../MobileNativeChatComposer'
import type { MobileNativeChatInputLockReason } from '../../mobile-native-chat-view-props'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'

export function useMobileNativeChatViewSend({
  draftKey,
  sessionId,
  inputLockReason,
  held,
  onSend,
  onClearSendError,
  pickedTargetSelection,
  member,
  sendWithPin,
  jumpToTail,
  replyComposerAvailable,
  composerPresent
}: {
  draftKey: string | null
  sessionId?: string | null
  inputLockReason: MobileNativeChatInputLockReason | null
  held: boolean
  onSend: MobileNativeChatSendProps['onSend']
  onClearSendError?: () => void
  pickedTargetSelection?: StructuredAgentSessionTargetSelection
  member: boolean
  sendWithPin: (send: () => Promise<boolean>) => Promise<boolean>
  jumpToTail: () => void
  replyComposerAvailable?: RefObject<boolean>
  composerPresent: boolean
}) {
  const readTargetSelection = useCallback(() => pickedTargetSelection, [pickedTargetSelection])
  const offlineQueue = useMobileNativeChatOfflineQueue({
    scope: draftKey,
    sessionId,
    inputLockReason: inputLockReason ?? null,
    held,
    send: onSend,
    readTargetSelection
  })
  const canReply = composerPresent && !offlineQueue.composerHidden
  useLayoutEffect(() => {
    if (replyComposerAvailable) {
      replyComposerAvailable.current = canReply
      return () => {
        replyComposerAvailable.current = false
      }
    }
  }, [replyComposerAvailable, canReply])
  // Typed card fallbacks still need the host's refusal. Never add them to a member's queue.
  const sendMessage = member ? onSend : offlineQueue.send
  const handleSend = useCallback(
    async (...send: Parameters<typeof onSend>): Promise<boolean> => {
      // Retire the previous notice before this action can report a new one.
      onClearSendError?.()
      const accepted = await sendWithPin(() => sendMessage(...send))
      if (accepted) {
        jumpToTail()
      }
      return accepted
    },
    [sendMessage, onClearSendError, sendWithPin, jumpToTail]
  )

  return { offlineQueue, handleSend }
}
