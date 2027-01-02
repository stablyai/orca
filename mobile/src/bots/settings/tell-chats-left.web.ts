import { useCallback } from 'react'
import { usePageBridgeClientIfPresent } from '../../transport/connection/client-context.web'

/** Through the app, since this page can close with the bot. */
export function useTellChatsLeft(hostId: string | undefined): (message: string) => void {
  const client = usePageBridgeClientIfPresent()
  return useCallback(
    (message) => {
      if (hostId) {
        client?.notifyBotChatsLeft({ hostId, message })
      }
    },
    [client, hostId]
  )
}
