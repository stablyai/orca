import { useCallback } from 'react'
import type { MobileNativeChatSendProps } from '../mobile-native-chat-composer-props'

/** A structured chat's send, which reports the message it created once the send has settled. */
export function useMobileNativeChatSettlingSend(
  onSend: MobileNativeChatSendProps['onSend'],
  onSettled: (clientMessageId: string) => void
): MobileNativeChatSendProps['onSend'] {
  return useCallback<typeof onSend>(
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
          onSettled(clientMessageId)
        }
      }
    },
    [onSend, onSettled]
  )
}
