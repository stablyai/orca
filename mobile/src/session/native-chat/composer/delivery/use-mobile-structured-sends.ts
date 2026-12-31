import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentJournalCursor } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSubmission } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-item-key'
import type { StructuredAgentSessionOptimisticMessage } from '../../../../../../src/shared/agent-session/view/structured-agent-session-message-projection'
import {
  structuredAgentSessionReadCoversSend,
  structuredAgentSessionSettledSends
} from '../../../../../../src/shared/agent-session/requests/structured-agent-session-send-settlement'
import { mergeSentImagePreviews } from '../drafts/mobile-native-chat-draft-reconcile'
import type { AgentSessionQueuedMessage } from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import type { MobileNativeChatSendErrorReporter } from './use-mobile-native-chat-send-error'
import {
  unconfirmedSendMessage,
  unconfirmedSendRestoredMessage
} from './use-mobile-native-chat-unconfirmed-sends'
import { returnMobileNativeChatInFlightSend } from '../drafts/mobile-native-chat-draft-store'
import {
  claimMobileNativeChatInFlightSends,
  readMobileNativeChatInFlightSend,
  releaseMobileNativeChatInFlightSends,
  settleMobileNativeChatInFlightSend,
  useMobileNativeChatSavedInFlightVersion
} from './mobile-native-chat-in-flight-sends'
import { useMobileUnresolvedSends } from './use-mobile-unresolved-sends'
import { inFlightKey } from './mobile-native-chat-send-key'
import {
  dropRecordedMobileNativeChatOfflineSends,
  settleMobileNativeChatOfflineSend
} from './mobile-native-chat-offline-sends'
import { prepareMobileStructuredSendBody } from './mobile-structured-send-body'
// Ordinary in-memory input outlives its request; exact host IDs retire it, and a lost reply hands it back at the deadline.

type MobileStructuredSend = StructuredAgentSessionOptimisticMessage

const NO_SENDS: readonly MobileStructuredSend[] = []
const NO_IMAGE_PREVIEWS: Record<string, string[]> = {}

function settleRecordedSend(key: string): void {
  const entry = readMobileNativeChatInFlightSend(key)
  if (entry) {
    settleMobileNativeChatOfflineSend(entry.scope, entry.send.id, true)
  }
  settleMobileNativeChatInFlightSend(key, 'sent')
}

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
  draftKey?: string | null
  sessionId?: string | null
  connected?: boolean
  cursor?: AgentJournalCursor | null
  submissions: readonly AgentJournalSubmission[]
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  onSendError: MobileNativeChatSendErrorReporter
  /** Asks the host whether it recorded a send; null where only the loaded pages can say. */
  confirmRecorded?: ((clientMessageId: string) => Promise<boolean> | null) | null
}): MobileStructuredSends {
  const { confirmRecorded = null, connected = true, cursor, onSendError } = args
  const { queuedMessages, sessionId = null, sessionKey, submissions, draftKey = null } = args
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
  const {
    ask,
    finishAsk,
    hold,
    settle,
    resolve,
    noteEchoes,
    replied,
    hasChat,
    unconfirmed,
    heldIds,
    inFlightIds
  } = useMobileUnresolvedSends(sessionKey, draftKey, sessionId, connected)
  const savedInFlightVersion = useMobileNativeChatSavedInFlightVersion()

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
  const onRecord = useMemo(() => {
    const { cards, recorded } = structuredAgentSessionSettledSends(
      submissions,
      (queuedMessages ?? []).map((message) => message.messageId)
    )
    return { has: (id: string) => cards.has(id) || recorded.has(id) }
  }, [queuedMessages, submissions])
  const recorded = useCallback(
    (ids: readonly string[]): Set<string> => new Set(ids.filter(onRecord.has)),
    [onRecord]
  )
  // A layout effect: the queue sends what it still holds from an ordinary one, in this same commit.
  useLayoutEffect(() => dropRecordedMobileNativeChatOfflineSends(onRecord), [onRecord])

  // Before a send returns to the box, ask its chat's host: the record can sit past the pages loaded here.
  const handBackUnlessRecorded = useCallback(
    (
      confirm: typeof confirmRecorded,
      clientMessageId: string,
      inFlightIds: () => string[],
      handBack: () => void
    ): void => {
      const asked = confirm?.(clientMessageId)
      if (!asked) {
        resolve([clientMessageId])
        handBack()
        return
      }
      ask(clientMessageId)
      void asked.then((onHost) => {
        const owned = finishAsk(clientMessageId)
        resolve([clientMessageId])
        const ids = inFlightIds()
        if (onHost) {
          for (const id of ids) {
            settleRecordedSend(id)
          }
          forget(new Set([clientMessageId]))
          return
        }
        // After the chat closed, hand back only a send no reopened chat has claimed.
        if (
          owned ||
          claimMobileNativeChatInFlightSends((scope, send) =>
            ids.includes(inFlightKey(scope, send))
          ).length
        ) {
          handBack()
        }
      })
    },
    [ask, finishAsk, forget, resolve]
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
        releaseMobileNativeChatInFlightSends(inFlightIds(new Set([clientMessageId])))
        return
      }
      hold(clientMessageId, () =>
        handBackUnlessRecorded(
          confirmRecorded,
          clientMessageId,
          () => inFlightIds(new Set([clientMessageId])),
          () => {
            // The host's record can arrive before the lost reply settles, so read what is still unrecorded now.
            if (isHeld(clientMessageId)) {
              forget(new Set([clientMessageId]))
              onUnconfirmed()
            }
          }
        )
      )
    },
    [confirmRecorded, forget, handBackUnlessRecorded, hold, isHeld, inFlightIds]
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Sends saved before the page last closed show and wait like live ones once their chat opens.
  useEffect(() => {
    if (sessionId === null) {
      return
    }
    for (const send of claimMobileNativeChatInFlightSends(
      (scope, saved) =>
        scope === draftKey && saved.kind === 'structured' && saved.sessionId === sessionId
    )) {
      const clientMessageId = send.clientMessageId ?? send.id
      if (recorded([clientMessageId]).has(clientMessageId)) {
        settleRecordedSend(send.key)
        continue
      }
      const saved =
        send.command && !send.drawn
          ? null
          : prepareMobileStructuredSendBody(
              send.text,
              [
                ...send.images.map(({ path }) => ({ path, previewUri: '' })),
                ...send.files.map(({ path }) => ({ kind: 'file' as const, path }))
              ],
              send.skills
            )
      if (saved?.ok) {
        keep({ clientMessageId, body: saved.body, queuedAt: null })
      }
      hold(clientMessageId, () =>
        handBackUnlessRecorded(
          confirmRecorded,
          clientMessageId,
          () => [send.key],
          () => {
            forget(new Set([clientMessageId]))
            if (readMobileNativeChatInFlightSend(send.key)) {
              const inBox = returnMobileNativeChatInFlightSend(send.key)
              onSendError(
                inBox && !send.command ? unconfirmedSendRestoredMessage() : unconfirmedSendMessage()
              )
            }
          }
        )
      )
    }
  }, [
    confirmRecorded,
    forget,
    handBackUnlessRecorded,
    hold,
    keep,
    onSendError,
    recorded,
    savedInFlightVersion,
    draftKey,
    sessionId
  ])

  const sends = sendsBySession[sessionKey] ?? NO_SENDS
  useEffect(() => {
    const held = heldIds()
    if (sends.length === 0 && held.length === 0) {
      return
    }
    const settled = recorded([...sends.map((send) => send.clientMessageId), ...held])
    for (const send of sends) {
      if (structuredAgentSessionReadCoversSend(cursor, send.recordedCursor)) {
        settled.add(send.clientMessageId)
      }
    }
    if (settled.size === 0) {
      return
    }
    // Before settling: a send already held when its row came is not an early echo.
    noteEchoes(sends, settled)
    settle(settled)
    for (const id of inFlightIds(settled)) {
      settleRecordedSend(id)
    }
    forget(settled)
  }, [heldIds, inFlightIds, cursor, forget, noteEchoes, recorded, sends, settle])

  // A saved send, which has no date, shows with its chat: alone it would hide that the chat is loading or failed to.
  const loaded = cursor != null
  const optimistic = useMemo(
    () => (loaded ? sends : sends.filter((send) => send.queuedAt !== null)),
    [loaded, sends]
  )

  return {
    optimistic,
    imagePreviewsByMessageId: imagePreviewsBySession[sessionKey] ?? NO_IMAGE_PREVIEWS,
    accept,
    acknowledge,
    reject,
    holdUnconfirmed,
    unconfirmed,
    hasUnconfirmed: hasChat
  }
}
