import { createContext, useMemo } from 'react'
import type { MobileNativeChatSendOutcome } from '../../composer/delivery/mobile-native-chat-send'

/** Sends text from inside the transcript as the user's own visible message. Callers gate it on a real gesture. */
export type MobileNativeChatFollowUpSend = {
  sessionId: string
  /** Resolves false when the chat refused it; never throws. */
  send: (text: string) => Promise<boolean>
}

/** Null where a transcript can't send into its chat: group rooms, terminal chats. */
export const MobileNativeChatFollowUpSendContext =
  createContext<MobileNativeChatFollowUpSend | null>(null)

/** The structured chat's own send: no composer chips or skills, the draft untouched, the follow-up setting obeyed. */
export function useMobileNativeChatFollowUpSend(
  sendWithOutcome: ((text: string) => Promise<MobileNativeChatSendOutcome>) | null,
  sessionId: string | null
): MobileNativeChatFollowUpSend | null {
  return useMemo(
    () =>
      sendWithOutcome && sessionId
        ? {
            sessionId,
            send: async (text) => {
              try {
                return (await sendWithOutcome(text)) !== 'rejected'
              } catch {
                return false
              }
            }
          }
        : null,
    [sendWithOutcome, sessionId]
  )
}
