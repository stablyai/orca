import { createContext, useContext, useLayoutEffect, useMemo, useRef } from 'react'
import type { MobileNativeChatSendOutcome } from '../../composer/delivery/mobile-native-chat-send'
import { readMobileNativeChatOfflineSends } from '../../composer/delivery/mobile-native-chat-offline-sends'

/** Sends text from inside the transcript as the user's own visible message. Callers gate it on a real gesture. */
export type MobileNativeChatFollowUpSend = {
  sessionId: string
  /** Resolves once the chat has it (sent, queued, or awaiting confirmation) or false when refused; never throws. */
  send: (text: string) => Promise<boolean>
}

/** Null where a transcript can't send into its chat: group rooms, terminal chats. */
export const MobileNativeChatFollowUpSendContext =
  createContext<MobileNativeChatFollowUpSend | null>(null)

// The transcript that shows a follow-up brings it into view, as a composer send does.
const reveals = new WeakMap<MobileNativeChatFollowUpSend, () => void>()

/** The structured chat's own send: no composer chips or skills, the draft untouched, the follow-up setting obeyed. */
export function useMobileNativeChatFollowUpSend(
  chat: {
    nativeChatSendWithOutcome: ((text: string) => Promise<MobileNativeChatSendOutcome>) | null
    /** The composer's draft scope, whose waiting offline messages go first. */
    chatDraftKey: string | null
  },
  sessionId: string | null
): MobileNativeChatFollowUpSend | null {
  const { nativeChatSendWithOutcome: sendWithOutcome, chatDraftKey: draftScope } = chat
  // The send is rebuilt with each options snapshot; reading it late keeps every visual's context stable.
  const latest = useRef(sendWithOutcome)
  useLayoutEffect(() => {
    latest.current = sendWithOutcome
  }, [sendWithOutcome])
  const sendable = sendWithOutcome !== null
  return useMemo(() => {
    if (!sendable || !sessionId) {
      return null
    }
    const followUp: MobileNativeChatFollowUpSend = {
      sessionId,
      send: async (text) => {
        const sendWithOutcome = latest.current
        // Never ahead of a message the user already queued, paused or not.
        if (!sendWithOutcome || readMobileNativeChatOfflineSends(draftScope).length > 0) {
          return false
        }
        try {
          // An unknown outcome stays on screen as the chat's to resolve, so resending would duplicate it.
          if ((await sendWithOutcome(text)) === 'rejected') {
            return false
          }
          reveals.get(followUp)?.()
          return true
        } catch {
          return false
        }
      }
    }
    return followUp
  }, [draftScope, sendable, sessionId])
}

/** Registers how the transcript under this chat's follow-ups jumps to its latest row. */
export function useMobileNativeChatFollowUpReveal(reveal: () => void): void {
  const followUp = useContext(MobileNativeChatFollowUpSendContext)
  useLayoutEffect(() => {
    if (!followUp) {
      return
    }
    reveals.set(followUp, reveal)
    return () => {
      if (reveals.get(followUp) === reveal) {
        reveals.delete(followUp)
      }
    }
  }, [followUp, reveal])
}
