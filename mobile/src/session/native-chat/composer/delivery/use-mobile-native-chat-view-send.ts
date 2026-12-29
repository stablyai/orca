import { useCallback } from 'react'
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
  onStructuredSendSettled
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
  onStructuredSendSettled?: (clientMessageId: string) => void
}) {
  const sendStructured = useCallback<typeof onSend>(
    async (text, intent) => {
      let clientMessageId: string | undefined
      try {
        return await onSend(text, {
          ...intent,
          onCreated: (id) => {
            clientMessageId = id
            intent?.onCreated?.(id)
          }
        })
      } finally {
        if (clientMessageId) {
          onStructuredSendSettled?.(clientMessageId)
        }
      }
    },
    [onSend, onStructuredSendSettled]
  )
  const sendToHost = onStructuredSendSettled ? sendStructured : onSend
  const readTargetSelection = useCallback(() => pickedTargetSelection, [pickedTargetSelection])
  const offlineQueue = useMobileNativeChatOfflineQueue({
    scope: draftKey,
    sessionId,
    inputLockReason: inputLockReason ?? null,
    held,
    send: sendToHost,
    readTargetSelection
  })
  // Typed card fallbacks still need the host's refusal. Never add them to a member's queue.
  const sendMessage = member ? sendToHost : offlineQueue.send
  const handleSend = useCallback(
    async (...send: Parameters<typeof onSend>): Promise<boolean> => {
      // Retire the previous notice before this action can report a new one.
      onClearSendError?.()
      return sendWithPin(() => sendMessage(...send))
    },
    [sendMessage, onClearSendError, sendWithPin]
  )

  return { offlineQueue, handleSend }
}
