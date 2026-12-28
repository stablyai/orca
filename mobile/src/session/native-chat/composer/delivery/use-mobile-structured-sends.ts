import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentJournalCursor } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSubmission } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-item-key'
import type { StructuredAgentSessionOptimisticMessage } from '../../../../../../src/shared/agent-session/view/structured-agent-session-message-projection'
import {
  structuredAgentSessionReadCoversSend,
  structuredAgentSessionSettledSends
} from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-settlement'
import type { MobileStructuredSendReceipt } from './mobile-structured-send-recorded-read'
import {
  mobileStructuredReplyOutcome,
  mobileStructuredSavedReplyId,
  settleMobileStructuredReply,
  useMobileStructuredRecoveryProjection
} from './mobile-structured-reply-recovery'
import { mergeSentImagePreviews } from '../drafts/mobile-native-chat-draft-reconcile'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import type { MobileNativeChatSendErrorReporter } from './use-mobile-native-chat-send-error'
import { createUnconfirmedSendDeadlines } from './unconfirmed-send-deadlines'
import {
  mobileNativeChatInFlightSendIds,
  readMobileNativeChatInFlightSend,
  releaseMobileNativeChatInFlightSends,
  settleMobileNativeChatInFlightSend
} from './mobile-native-chat-in-flight-sends'
import { useRestoreSavedMobileStructuredSends } from './use-restore-saved-mobile-structured-sends'
import { useMobileUnresolvedSends } from './use-mobile-unresolved-sends'
import { settleMobileNativeChatOfflineSend } from './mobile-native-chat-offline-sends'
// Ordinary in-memory input outlives its request; exact host IDs retire it, and a lost reply hands it back at the deadline.

type MobileStructuredSend = StructuredAgentSessionOptimisticMessage

const NO_SENDS: readonly MobileStructuredSend[] = []
const NO_IMAGE_PREVIEWS: Record<string, string[]> = {}

export type MobileStructuredSends = {
  optimistic: readonly StructuredAgentSessionOptimisticMessage[]
  imagePreviewsByMessageId: Record<string, string[]>
  accept: (send: StructuredAgentSessionOptimisticMessage, images?: string[]) => void
  acknowledge: (clientMessageId: string, cursor?: AgentJournalCursor) => void
  reject: (clientMessageId: string) => void
  holdUnconfirmed: (clientMessageId: string, onUnconfirmed: () => void) => void
  /** A send of this chat's whose outcome is unknown: lost reply or saved from before a reopen. */
  unconfirmed: boolean
  /** Live check for a chat's unconfirmed sends before React commits a hold. */
  hasUnconfirmed: (sessionKey: string) => boolean
}

export function useMobileStructuredSends(args: {
  sessionKey: string
  composerScopeKey?: string | null
  sessionId?: string | null
  connected?: boolean
  cursor?: AgentJournalCursor | null
  submissions: readonly AgentJournalSubmission[]
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  onSendError: MobileNativeChatSendErrorReporter
  /** Asks the host whether it recorded a send; null where only the loaded pages can say. */
  confirmRecorded?:
    | ((clientMessageId: string) => Promise<MobileStructuredSendReceipt | null> | null)
    | null
}): MobileStructuredSends {
  const {
    composerScopeKey = null,
    confirmRecorded = null,
    connected = true,
    cursor,
    onSendError,
    queuedMessages,
    sessionId = null,
    sessionKey,
    submissions
  } = args
  const [sendsBySession, setSendsBySession] = useState<
    Record<string, readonly MobileStructuredSend[]>
  >({})
  const [imagePreviewsBySession, setImagePreviewsBySession] = useState<
    Record<string, Record<string, string[]>>
  >({})
  const mountedRef = useRef(false)
  const sendsBySessionRef = useRef(sendsBySession)
  useLayoutEffect(() => {
    sendsBySessionRef.current = sendsBySession
  }, [sendsBySession])
  // Held sends by journal id; their deadlines pause while the host is out.
  const [holds] = useState(createUnconfirmedSendDeadlines<string>)
  // Expired holds whose host lookup is out: a row arriving meanwhile still settles them.
  const [asking] = useState(() => new Set<string>())
  // Every held or still-asked send, so the chat's other controls can wait on it.
  const { hold, settle, resolve, noteEchoes, replied, hasChat, unconfirmed } =
    useMobileUnresolvedSends(sessionKey, holds)
  useLayoutEffect(() => {
    holds.setConnected(connected)
  }, [connected, holds])

  // Capture chat ownership before asynchronous replies can cross a tab switch.
  const keep = useCallback(
    (send: MobileStructuredSend) => {
      if (mountedRef.current) {
        setSendsBySession((previous) => ({
          ...previous,
          [sessionKey]: (previous[sessionKey] ?? []).some(
            (entry) => entry.clientMessageId === send.clientMessageId
          )
            ? previous[sessionKey].map((entry) =>
                entry.clientMessageId === send.clientMessageId ? send : entry
              )
            : [...(previous[sessionKey] ?? []), send]
        }))
      }
    },
    [sessionKey]
  )
  const forget = useCallback(
    (ids: ReadonlySet<string>) =>
      setSendsBySession((previous) => {
        const current = previous[sessionKey] ?? []
        const kept = current.filter((send) => !ids.has(send.clientMessageId))
        if (kept.length === current.length) {
          return previous
        }
        const next = { ...previous, [sessionKey]: kept }
        if (kept.length === 0) {
          delete next[sessionKey]
        }
        return next
      }),
    [sessionKey]
  )
  const accept = useCallback(
    (send: StructuredAgentSessionOptimisticMessage, images?: string[]) => {
      keep(send)
      if (images?.length) {
        // Use the host’s row id so attached photos survive acceptance or failure.
        const messageId = agentJournalSubmissionKey(send.clientMessageId)
        setImagePreviewsBySession((previous) =>
          mergeSentImagePreviews(previous, sessionKey, [{ messageId, images }])
        )
      }
    },
    [keep, sessionKey]
  )
  const acknowledge = useCallback(
    (clientMessageId: string, recordedCursor?: AgentJournalCursor) => {
      // Its reply came after all: no lost reply will ask about it.
      replied(clientMessageId)
      if (mountedRef.current) {
        setSendsBySession((previous) => {
          const sends = previous[sessionKey]
          if (!sends?.some((send) => send.clientMessageId === clientMessageId)) {
            return previous
          }
          return {
            ...previous,
            [sessionKey]: sends.map((send) =>
              send.clientMessageId === clientMessageId
                ? { ...send, phase: 'recorded', ...(recordedCursor ? { recordedCursor } : {}) }
                : send
            )
          }
        })
      }
    },
    [replied, sessionKey]
  )
  const reject = useCallback(
    (clientMessageId: string) => {
      replied(clientMessageId)
      forget(new Set([clientMessageId]))
    },
    [forget, replied]
  )
  // The journal records a send under its id: once it does, the saved copy goes.
  const recorded = useCallback(
    (ids: readonly string[]): Set<string> => {
      const { cards, recorded } = structuredAgentSessionSettledSends(
        submissions,
        (queuedMessages ?? []).map((message) => message.messageId)
      )
      return new Set(ids.filter((id) => cards.has(id) || recorded.has(id)))
    },
    [queuedMessages, submissions]
  )
  const projection = useMobileStructuredRecoveryProjection(args)
  const projectionRef = useRef({ sessionKey, projection })
  useLayoutEffect(() => {
    projectionRef.current = { sessionKey, projection }
  }, [projection, sessionKey])

  // The original host and operation ID still apply if the user changes chats during the read.
  const handBackUnlessRecorded = useCallback(
    function checkRecorded(
      clientMessageId: string,
      handBack: () => void,
      previouslyRecorded = false
    ): void {
      const replyId = mobileStructuredSavedReplyId(clientMessageId)
      const finish = (receipt: MobileStructuredSendReceipt | null) => {
        if (replyId) {
          const current = projectionRef.current
          const loaded = current.sessionKey === sessionKey ? current.projection : projection
          const outcome = mobileStructuredReplyOutcome(
            receipt ?? (previouslyRecorded ? { recorded: true } : null),
            loaded.replyDisposition(clientMessageId)
          )
          if (
            settleMobileStructuredReply(replyId, clientMessageId, outcome, onSendError) === 'hold'
          ) {
            if (mountedRef.current) {
              holds.hold(clientMessageId, () => checkRecorded(clientMessageId, handBack, true))
            } else {
              releaseMobileNativeChatInFlightSends([replyId])
            }
            return
          }
          forget(new Set([clientMessageId]))
        } else if (receipt?.recorded) {
          for (const id of mobileNativeChatInFlightSendIds(new Set([clientMessageId]))) {
            settleMobileNativeChatInFlightSend(id)
          }
          forget(new Set([clientMessageId]))
        } else {
          handBack()
        }
        resolve([clientMessageId])
      }
      const asked = confirmRecorded?.(clientMessageId)
      if (!asked) {
        finish(null)
        return
      }
      asking.add(clientMessageId)
      void asked.then((receipt) => {
        asking.delete(clientMessageId)
        finish(receipt)
      })
    },
    [asking, confirmRecorded, forget, holds, onSendError, projection, resolve, sessionKey]
  )

  const isHeld = useCallback(
    (clientMessageId: string) =>
      (sendsBySessionRef.current[sessionKey] ?? []).some(
        (send) => send.clientMessageId === clientMessageId
      ),
    [sessionKey]
  )
  const holdUnconfirmed = useCallback(
    (clientMessageId: string, onUnconfirmed: () => void) => {
      if (!mountedRef.current) {
        // The saved copy waits for the chat's next open instead.
        releaseMobileNativeChatInFlightSends(
          mobileNativeChatInFlightSendIds(new Set([clientMessageId]))
        )
        return
      }
      hold(clientMessageId, () =>
        handBackUnlessRecorded(clientMessageId, () => {
          // The host's record can arrive before the lost reply settles, so read what is still unrecorded now.
          if (isHeld(clientMessageId)) {
            forget(new Set([clientMessageId]))
            onUnconfirmed()
          }
        })
      )
    },
    [forget, handBackUnlessRecorded, hold, isHeld]
  )

  useRestoreSavedMobileStructuredSends({
    composerScopeKey,
    handBackUnlessRecorded,
    hold,
    onSendError,
    projection,
    recorded,
    sessionId
  })

  const sends = sendsBySession[sessionKey] ?? NO_SENDS
  useEffect(() => {
    const held = [...holds.keys(), ...asking]
    if (sends.length === 0 && held.length === 0) {
      return
    }
    const settled = new Set(
      [...sends.map((send) => send.clientMessageId), ...held].filter(
        (id) =>
          projection.hasSettled(id) || (!mobileStructuredSavedReplyId(id) && recorded([id]).has(id))
      )
    )
    for (const send of sends) {
      if (
        !mobileStructuredSavedReplyId(send.clientMessageId) &&
        structuredAgentSessionReadCoversSend(cursor, send.recordedCursor)
      ) {
        settled.add(send.clientMessageId)
      }
    }
    if (settled.size === 0) {
      return
    }
    // Before settling: a send already held when its row came is not an early echo.
    noteEchoes(sends, settled)
    settle(settled)
    for (const id of mobileNativeChatInFlightSendIds(settled)) {
      // The host can record a queued send before its reply. Don't save it as waiting again.
      const entry = readMobileNativeChatInFlightSend(id)
      if (entry) {
        settleMobileNativeChatOfflineSend(entry.scope, id, true)
      }
      settleMobileNativeChatInFlightSend(id, entry?.send.reply ? 'sent' : 'kept')
    }
    forget(settled)
  }, [asking, cursor, forget, holds, noteEchoes, projection, recorded, sends, settle])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      const held = holds.keys()
      holds.clear()
      // A send still unconfirmed stays saved; the chat's next open waits on it again.
      releaseMobileNativeChatInFlightSends(mobileNativeChatInFlightSendIds(new Set(held)))
    }
  }, [holds])

  return {
    optimistic: sends,
    imagePreviewsByMessageId: imagePreviewsBySession[sessionKey] ?? NO_IMAGE_PREVIEWS,
    accept,
    acknowledge,
    reject,
    holdUnconfirmed,
    unconfirmed,
    hasUnconfirmed: hasChat
  }
}
