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
import { createUnconfirmedSendDeadlines } from './unconfirmed-send-deadlines'
import { returnMobileNativeChatInFlightSend } from '../drafts/mobile-native-chat-draft-store'
import {
  claimMobileNativeChatInFlightSends,
  mobileNativeChatInFlightSendIds,
  readMobileNativeChatInFlightSend,
  releaseMobileNativeChatInFlightSends,
  settleMobileNativeChatInFlightSend,
  useMobileNativeChatSavedInFlightVersion
} from './mobile-native-chat-in-flight-sends'
import { useMobileUnresolvedSends } from './use-mobile-unresolved-sends'
import {
  dropRecordedMobileNativeChatOfflineSends,
  settleMobileNativeChatOfflineSend
} from './mobile-native-chat-offline-sends'
import { prepareMobileStructuredSendBody } from './mobile-structured-send-body'
// Ordinary in-memory input outlives its request; exact host IDs retire it, and a lost reply hands it back at the deadline.

type MobileStructuredSend = StructuredAgentSessionOptimisticMessage & {
  delivery?: 'queue-if-active'
  targetAgent?: AgentSessionQueuedMessage['targetAgent']
  /** The queue as it read when the host answered that it holds this send; the next one has its card. */
  queuedAfter?: readonly AgentSessionQueuedMessage[] | null
}

const NO_SENDS: readonly MobileStructuredSend[] = []
const NO_IMAGE_PREVIEWS: Record<string, string[]> = {}

/** A send that had to wait when it left is drawn in the queue instead of the transcript. */
function splitQueueingSends(
  sends: readonly MobileStructuredSend[],
  onRecord: (clientMessageId: string) => boolean
) {
  const queues = (send: MobileStructuredSend) =>
    send.delivery === 'queue-if-active' && send.phase === undefined
  return sends.some(queues)
    ? {
        optimistic: sends.filter((send) => !queues(send)),
        // The host's own card or row can arrive a commit before this copy is forgotten.
        queueing: sends.filter((send) => queues(send) && !onRecord(send.clientMessageId))
      }
    : { optimistic: sends, queueing: NO_SENDS }
}

function settleRecordedSend(id: string): void {
  const entry = readMobileNativeChatInFlightSend(id)
  if (entry) {
    settleMobileNativeChatOfflineSend(entry.scope, id, true)
  }
  settleMobileNativeChatInFlightSend(id)
}

export type MobileStructuredSends = {
  /** Drawn in the transcript. */
  optimistic: readonly StructuredAgentSessionOptimisticMessage[]
  /** On their way to the working chat's queue: drawn there, never in the transcript. */
  queueing: readonly MobileStructuredSend[]
  imagePreviewsByMessageId: Record<string, string[]>
  accept: (send: MobileStructuredSend, images?: string[]) => void
  acknowledge: (clientMessageId: string, cursor?: AgentJournalCursor) => void
  reject: (clientMessageId: string) => void
  /** The host queued it: kept drawn until the queue that holds its card arrives. */
  acknowledgeQueued: (clientMessageId: string) => void
  holdUnconfirmed: (clientMessageId: string, onUnconfirmed: () => void) => void
  /** A send of this chat's whose outcome is unknown: lost reply or saved from before a reopen. */
  unconfirmed: boolean
  /** Live check for a chat's unconfirmed sends before React commits a hold. */
  hasUnconfirmed: (sessionKey: string) => boolean
}

export function useMobileStructuredSends(args: {
  sessionKey: string
  sessionId?: string | null
  connected?: boolean
  cursor?: AgentJournalCursor | null
  submissions: readonly AgentJournalSubmission[]
  queuedMessages: readonly AgentSessionQueuedMessage[] | null
  /** A turn runs or the queue holds a next card, so a queueing send waits. */
  sendsWait?: boolean
  onSendError: MobileNativeChatSendErrorReporter
  /** Asks the host whether it recorded a send; null where only the loaded pages can say. */
  confirmRecorded?: ((clientMessageId: string) => Promise<boolean> | null) | null
}): MobileStructuredSends {
  const { confirmRecorded = null, connected = true, cursor, onSendError } = args
  const { queuedMessages, sendsWait = false, sessionId = null, sessionKey, submissions } = args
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
  // By chat: a late reply can land after a switch to another one.
  const shownQueuesRef = useRef(new Map<string, typeof queuedMessages>())
  const sendsWaitRef = useRef(sendsWait)
  useLayoutEffect(() => {
    shownQueuesRef.current.set(sessionKey, queuedMessages)
    sendsWaitRef.current = sendsWait
  }, [queuedMessages, sendsWait, sessionKey])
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
  const amend = useCallback(
    (clientMessageId: string, change: Partial<MobileStructuredSend>) =>
      setSendsBySession((previous) => {
        const sends = previous[sessionKey]
        if (!sends?.some((send) => send.clientMessageId === clientMessageId)) {
          return previous
        }
        return {
          ...previous,
          [sessionKey]: sends.map((send) =>
            send.clientMessageId === clientMessageId ? { ...send, ...change } : send
          )
        }
      }),
    [sessionKey]
  )
  const accept = useCallback(
    (send: MobileStructuredSend, images?: string[]) => {
      // Placed once: an idle chat's send starts its turn, and must not move to the queue then.
      keep(sendsWaitRef.current ? send : { ...send, delivery: undefined })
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
        amend(clientMessageId, {
          phase: 'recorded',
          ...(recordedCursor ? { recordedCursor } : {})
        })
      }
    },
    [amend, replied]
  )
  const acknowledgeQueued = useCallback(
    (clientMessageId: string) => {
      replied(clientMessageId)
      amend(clientMessageId, { queuedAfter: shownQueuesRef.current.get(sessionKey) ?? null })
    },
    [amend, replied, sessionKey]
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
      asking.add(clientMessageId)
      void asked.then((onHost) => {
        const owned = asking.delete(clientMessageId)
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
        if (owned || claimMobileNativeChatInFlightSends((_, { id }) => ids.includes(id)).length) {
          handBack()
        }
      })
    },
    [asking, forget, resolve]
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
      amend(clientMessageId, { phase: 'unconfirmed' })
      hold(clientMessageId, () =>
        handBackUnlessRecorded(
          confirmRecorded,
          clientMessageId,
          () => mobileNativeChatInFlightSendIds(new Set([clientMessageId])),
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
    [amend, confirmRecorded, forget, handBackUnlessRecorded, hold, isHeld]
  )

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      const held = [...holds.keys(), ...asking]
      holds.clear()
      asking.clear()
      // A send still unconfirmed stays saved; the chat's next open waits on it again.
      releaseMobileNativeChatInFlightSends(mobileNativeChatInFlightSendIds(new Set(held)))
    }
  }, [asking, holds])

  // Sends saved before the page last closed show and wait like live ones once their chat opens.
  useEffect(() => {
    if (sessionId === null) {
      return
    }
    for (const send of claimMobileNativeChatInFlightSends(
      (_scope, saved) => saved.kind === 'structured' && saved.sessionId === sessionId
    )) {
      const clientMessageId = send.clientMessageId ?? send.id
      if (recorded([clientMessageId]).has(clientMessageId)) {
        settleRecordedSend(send.id)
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
          () => [send.id],
          () => {
            forget(new Set([clientMessageId]))
            if (readMobileNativeChatInFlightSend(send.id)) {
              const inBox = returnMobileNativeChatInFlightSend(send.id)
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
    sessionId
  ])

  const sends = sendsBySession[sessionKey] ?? NO_SENDS
  useEffect(() => {
    const held = [...holds.keys(), ...asking]
    if (sends.length === 0 && held.length === 0) {
      return
    }
    const settled = recorded([...sends.map((send) => send.clientMessageId), ...held])
    for (const send of sends) {
      const queueMovedOn =
        send.queuedAfter !== undefined && queuedMessages && queuedMessages !== send.queuedAfter
      if (queueMovedOn || structuredAgentSessionReadCoversSend(cursor, send.recordedCursor)) {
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
      settleRecordedSend(id)
    }
    forget(settled)
  }, [asking, cursor, forget, holds, noteEchoes, queuedMessages, recorded, sends, settle])

  // A saved send, which has no date, shows with its chat: alone it would hide that the chat is loading or failed to.
  const loaded = cursor != null
  const { optimistic, queueing } = useMemo(() => {
    const shown = loaded ? sends : sends.filter((send) => send.queuedAt !== null)
    return splitQueueingSends(shown, onRecord.has)
  }, [loaded, onRecord, sends])

  return {
    optimistic,
    queueing,
    imagePreviewsByMessageId: imagePreviewsBySession[sessionKey] ?? NO_IMAGE_PREVIEWS,
    accept,
    acknowledge,
    reject,
    acknowledgeQueued,
    holdUnconfirmed,
    unconfirmed,
    hasUnconfirmed: hasChat
  }
}
