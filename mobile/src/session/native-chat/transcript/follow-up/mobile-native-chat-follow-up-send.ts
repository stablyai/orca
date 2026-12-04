import { createContext, useLayoutEffect, useMemo, useRef } from 'react'
import type { MobileNativeChatSendOutcome } from '../../composer/delivery/mobile-native-chat-send'

/** Sends text from inside the transcript as the user's own visible message. Callers gate it on a real gesture. */
export type MobileNativeChatFollowUpSend = {
  sessionId: string
  /** Resolves once the chat has it (sent, queued, or awaiting confirmation) or false when refused; never throws. */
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
  // The send is rebuilt with each options snapshot; reading it late keeps every visual's context stable.
  const latest = useRef(sendWithOutcome)
  useLayoutEffect(() => {
    latest.current = sendWithOutcome
  }, [sendWithOutcome])
  const sendable = sendWithOutcome !== null
  return useMemo(
    () =>
      sendable && sessionId
        ? {
            sessionId,
            send: async (text) => {
              const sendWithOutcome = latest.current
              if (!sendWithOutcome) {
                return false
              }
              try {
                // An unknown outcome stays on screen as the chat's to resolve, so resending would duplicate it.
                return (await sendWithOutcome(text)) !== 'rejected'
              } catch {
                return false
              }
            }
          }
        : null,
    [sendable, sessionId]
  )
}
