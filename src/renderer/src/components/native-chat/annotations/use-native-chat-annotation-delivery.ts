import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionMessageText } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-hand-back'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { getNativeChatAnnotationsStore } from '@/store/native-chat/annotations/native-chat-annotations-store'
import {
  currentNativeChatAnnotationTabBoot,
  STALE_CROSS_TAB_DELIVERY_MS,
  isStaleUnissuedNativeChatAnnotationDelivery,
  isUnconfirmedPriorNativeChatAnnotationDelivery,
  nativeChatAnnotationDeliveryStorage,
  type NativeChatAnnotationDelivery
} from '@/store/native-chat/annotations/native-chat-annotation-delivery'

type DeliveryCard = { messageId: string; state: 'waiting' | 'returned'; text?: string }

export function structuredChatAnnotationSurface({
  tabId,
  target,
  sessionId,
  isVisible,
  isFocusedGroup
}: Pick<
  NativeChatStructuredViewProps,
  'tabId' | 'target' | 'sessionId' | 'isVisible' | 'isFocusedGroup'
>) {
  return {
    tabId,
    sessionId,
    isVisible,
    isFocusedGroup,
    annotationScopeKey: JSON.stringify(['structured', target, sessionId]),
    withdrawUnrecordedSend: (id: string) => withdrawAnnotationSend(target, sessionId, id)
  }
}

async function withdrawAnnotationSend(
  target: RuntimeClientTarget,
  sessionId: string,
  clientMessageId: string
): Promise<boolean> {
  const result = await callStructuredAgentSession<{ withdrawn: boolean }>(
    target,
    'agentSession.withdrawUnrecordedSend',
    { sessionId, clientMessageId }
  )
  return result.withdrawn
}

type DeliveryState = {
  submissions: readonly AgentJournalSubmission[]
  cards: readonly DeliveryCard[]
  journalItems?: readonly AgentJournalRenderItem[]
  hostSynced?: boolean
}

function latestSubmissionForDelivery(
  submissions: readonly AgentJournalSubmission[],
  messageId: string
): AgentJournalSubmission | undefined {
  return submissions
    .filter((entry) => entry.queuedMessageId === messageId || entry.clientMessageId === messageId)
    .sort(
      (left, right) =>
        right.submittedAt - left.submittedAt || (right.resolvedAt ?? 0) - (left.resolvedAt ?? 0)
    )
    .at(0)
}

function acceptedMessageText(
  journalItems: readonly AgentJournalRenderItem[] | undefined,
  submission: AgentJournalSubmission
): string | undefined {
  if (!journalItems) {
    return undefined
  }
  const item = journalItems.find(
    (entry) => entry.itemId === agentJournalSubmissionKey(submission.clientMessageId)
  )
  return item?.body.kind === 'message' ? structuredAgentSessionMessageText(item.body) : undefined
}

function acceptedDeliveryCarriesAnnotations(
  delivery: NativeChatAnnotationDelivery,
  submission: AgentJournalSubmission,
  journalItems: readonly AgentJournalRenderItem[] | undefined
): boolean {
  if (!delivery.annotationText) {
    return true
  }
  if (
    delivery.payloadFingerprint !== undefined &&
    submission.payloadFingerprint === delivery.payloadFingerprint
  ) {
    return true
  }
  const text = acceptedMessageText(journalItems, submission)
  if (text !== undefined) {
    return text.includes(delivery.annotationText)
  }
  return delivery.payloadFingerprint === undefined
}

export function reconcileNativeChatAnnotationDeliveries(
  scopeKey: string,
  state: DeliveryState
): void {
  const store = getNativeChatAnnotationsStore(scopeKey)
  const unconfirmed: string[] = []
  for (const delivery of nativeChatAnnotationDeliveryStorage(
    scopeKey,
    store.reportReadError
  ).read()) {
    const card = state.cards.find((entry) => entry.messageId === delivery.messageId)
    const submission = latestSubmissionForDelivery(state.submissions, delivery.messageId)
    if (card?.state === 'returned') {
      store.settleDelivery(delivery.messageId, 'returned')
    } else if (card?.state === 'waiting') {
      // Keep reservation held while an editable waiting card can still be edited back.
      store.settleDelivery(delivery.messageId, 'waiting')
    } else if (submission?.dispatchState === 'accepted') {
      store.settleDelivery(
        delivery.messageId,
        acceptedDeliveryCarriesAnnotations(delivery, submission, state.journalItems)
          ? 'accepted'
          : 'returned'
      )
    } else if (submission?.dispatchState === 'rejected') {
      store.settleDelivery(delivery.messageId, 'returned')
    } else if (submission) {
      store.settleDelivery(delivery.messageId, 'waiting')
    } else if (isStaleUnissuedNativeChatAnnotationDelivery(delivery)) {
      store.settleDelivery(delivery.messageId, 'returned')
    } else if (state.hostSynced && isUnconfirmedPriorNativeChatAnnotationDelivery(delivery)) {
      unconfirmed.push(delivery.messageId)
    }
  }
  store.setUnconfirmedDeliveries(unconfirmed)
}

export function useNativeChatAnnotationDelivery(scopeKey: string, state: DeliveryState): void {
  const { cards, submissions, journalItems, hostSynced } = state
  const store = getNativeChatAnnotationsStore(scopeKey)
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const lastAttempt = useRef<string | undefined>(undefined)
  useEffect(() => {
    let timer: number | undefined
    const check = (): void => {
      try {
        const deliveries = nativeChatAnnotationDeliveryStorage(
          scopeKey,
          store.reportReadError
        ).read()
        if (deliveries.length === 0) {
          lastAttempt.current = undefined
          store.setUnconfirmedDeliveries([])
          return
        }
        const now = Date.now()
        const current = currentNativeChatAnnotationTabBoot()
        let nextCheck = Infinity
        if (hostSynced) {
          for (const delivery of deliveries) {
            const owner = delivery.attempted ?? delivery.unissued
            if (!delivery.returned && owner?.at !== undefined && owner.tabId !== current?.tabId) {
              const deadline = owner.at + STALE_CROSS_TAB_DELIVERY_MS
              if (deadline > now) {
                nextCheck = Math.min(nextCheck, deadline)
              }
            }
          }
        }
        if (Number.isFinite(nextCheck)) {
          timer = window.setTimeout(
            () => {
              lastAttempt.current = undefined
              check()
            },
            Math.min(nextCheck - now, STALE_CROSS_TAB_DELIVERY_MS)
          )
        }
        const matchedTexts = deliveries.map((delivery) => {
          const submission = latestSubmissionForDelivery(submissions, delivery.messageId)
          return submission ? acceptedMessageText(journalItems, submission) : undefined
        })
        const stateKey = JSON.stringify([
          scopeKey,
          cards,
          submissions,
          matchedTexts,
          hostSynced === true,
          snapshot.persistenceError
        ])
        const attempt = JSON.stringify([stateKey, deliveries])
        if (lastAttempt.current === attempt) {
          return
        }
        lastAttempt.current = attempt
        reconcileNativeChatAnnotationDeliveries(scopeKey, {
          cards,
          submissions,
          journalItems,
          hostSynced
        })
      } catch {
        const stateKey = JSON.stringify([
          scopeKey,
          cards,
          submissions,
          hostSynced === true,
          snapshot.persistenceError
        ])
        if (lastAttempt.current === stateKey) {
          return
        }
        lastAttempt.current = stateKey
        // Store persistence reports unavailable storage through the annotation tray.
        store.retryPersistence()
      }
    }
    check()
    return () => window.clearTimeout(timer)
  }, [scopeKey, snapshot, cards, submissions, journalItems, hostSynced, store])
}
