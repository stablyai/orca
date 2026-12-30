import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { MobileNativeChatOwnInputs } from '../../composer/delivery/mobile-native-chat-send'
import { returnMobileNativeChatInFlightSend } from '../../composer/drafts/mobile-native-chat-draft-store'
import {
  appendMobileNativeChatPending,
  combineMobileNativeChatPending,
  mergeWaitingSessionPending,
  refuseMobileNativeChatPending,
  removeWaitingSessionPending,
  withdrawMobileNativeChatPending,
  type MobileNativeChatPendingMessage,
  type MobileNativeChatSendOrigin
} from './mobile-native-chat-pending-echo'

const NO_PENDING_MESSAGES: MobileNativeChatPendingMessage[] = []

/** The messages a terminal chat draws before its transcript has them, from the tap to their row. */
export function useMobileNativeChatPendingSends(args: {
  draftKey: string | null
  pendingKey: string | null
}) {
  const { draftKey, pendingKey } = args
  const [pendingBySession, setPendingBySession] = useState<
    Record<string, MobileNativeChatPendingMessage[]>
  >({})
  const [pendingWaitingForSession, setPendingWaitingForSession] = useState<
    Record<string, MobileNativeChatPendingMessage[]>
  >({})
  const drewSendRef = useRef(false)
  // Null once the chat has closed.
  const refusedRef = useRef<Set<string> | null>(null)
  const showSend = useCallback(
    (id: string, origin: MobileNativeChatSendOrigin, text: string, images?: string[]) => {
      drewSendRef.current = true
      refusedRef.current?.delete(id)
      const key = origin.pendingKey
      if (key) {
        setPendingBySession((previous) =>
          appendMobileNativeChatPending(previous, key, id, origin, text, images)
        )
      } else {
        setPendingWaitingForSession((previous) =>
          appendMobileNativeChatPending(previous, origin.draftKey, id, origin, text, images)
        )
      }
    },
    []
  )
  const refuseSend = useCallback((id: string, resend: MobileNativeChatOwnInputs) => {
    if (!refusedRef.current) {
      returnMobileNativeChatInFlightSend(id)
      return
    }
    refusedRef.current.add(id)
    const refuse = (previous: Record<string, MobileNativeChatPendingMessage[]>) =>
      refuseMobileNativeChatPending(previous, id, resend)
    setPendingBySession(refuse)
    setPendingWaitingForSession(refuse)
  }, [])
  const withdrawSend = useCallback((id: string) => {
    refusedRef.current?.delete(id)
    const withdraw = (previous: Record<string, MobileNativeChatPendingMessage[]>) =>
      withdrawMobileNativeChatPending(previous, id)
    setPendingBySession(withdraw)
    setPendingWaitingForSession(withdraw)
  }, [])
  // The chat closes with its unsent messages still in it: their words wait in the box.
  useEffect(() => {
    const refused = new Set<string>()
    refusedRef.current = refused
    return () => {
      refusedRef.current = null
      refused.forEach((id) => returnMobileNativeChatInFlightSend(id))
    }
  }, [])

  const waitingForSession = draftKey
    ? (pendingWaitingForSession[draftKey] ?? NO_PENDING_MESSAGES)
    : NO_PENDING_MESSAGES
  // Before paint: an answer landing between the two would be lost with the waiting copy.
  useLayoutEffect(() => {
    if (!draftKey || !pendingKey || waitingForSession.length === 0) {
      return
    }
    const movedIds = new Set(waitingForSession.map((item) => item.id))
    setPendingBySession((state) => mergeWaitingSessionPending(state, pendingKey, waitingForSession))
    setPendingWaitingForSession((previous) =>
      removeWaitingSessionPending(previous, draftKey, movedIds)
    )
  }, [draftKey, pendingKey, waitingForSession])

  // A restarted agent has a new session, which would hide the old one's refused messages: back to the box.
  useEffect(() => {
    if (!pendingKey) {
      return
    }
    for (const [key, entries] of Object.entries(pendingBySession)) {
      if (key !== pendingKey && key.startsWith(`${draftKey}\0`)) {
        for (const { id } of entries.filter((entry) => entry.delivery === 'rejected')) {
          returnMobileNativeChatInFlightSend(id)
          withdrawSend(id)
        }
      }
    }
  }, [draftKey, pendingBySession, pendingKey, withdrawSend])

  const sessionPending = pendingKey
    ? (pendingBySession[pendingKey] ?? NO_PENDING_MESSAGES)
    : NO_PENDING_MESSAGES
  const pending = combineMobileNativeChatPending(sessionPending, waitingForSession)

  return {
    pending,
    setPendingBySession,
    drewSendRef,
    refusedRef,
    showSend,
    refuseSend,
    withdrawSend
  }
}
