import { useCallback, useLayoutEffect, type RefObject } from 'react'
import { useMobileNativeChatOfflineQueue } from './use-mobile-native-chat-offline-sends'
import type { MobileNativeChatSendProps } from '../MobileNativeChatComposer'
import type { MobileNativeChatInputLockReason } from '../../mobile-native-chat-view-props'

export function useMobileNativeChatViewSend({
  draftKey,
  sessionId,
  inputLockReason,
  held,
  onSend,
  onClearSendError,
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
  jumpToTail: () => void
  replyComposerAvailable?: RefObject<boolean>
  composerPresent: boolean
}) {
  const offlineQueue = useMobileNativeChatOfflineQueue({
    scope: draftKey,
    sessionId,
    inputLockReason: inputLockReason ?? null,
    held,
    send: onSend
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
  const handleSend = useCallback(
    async (...send: Parameters<typeof onSend>): Promise<boolean> => {
      // Retire the previous notice before this action can report a new one.
      onClearSendError?.()
      const accepted = await offlineQueue.send(...send)
      if (!accepted) {
        return false
      }
      jumpToTail()
      return true
    },
    [offlineQueue.send, onClearSendError, jumpToTail]
  )

  return { offlineQueue, handleSend }
}
