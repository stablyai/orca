import { useCallback } from 'react'
import { botCleanupWarning } from '../bot-cleanup-warning'

/** Has the computer's list say what a deleted bot left in an agent. */
export function useTellChatsLeft(hostId: string | undefined): (message: string) => void {
  return useCallback(
    (message) => {
      if (hostId) {
        botCleanupWarning.remember(hostId, { kind: 'chats', message })
      }
    },
    [hostId]
  )
}
