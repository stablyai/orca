// In-memory ConnectorReplyJournal double with fault injection for conformance tests.
import type {
  JournalConnectorFilledReply,
  JournalConnectorReplyFill,
  JournalConnectorReplyKey,
  JournalConnectorReplyRow
} from '../../../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorFailure } from '../../../../shared/connectors/connector-cloud-contract'
import type { ConnectorSource } from '../../../../shared/connectors/external-conversation-link'
import type { ConnectorReplyJournal } from '../../../connector-cloud/connector-reply-outbox'
import type { ConversationKey } from '../../external-conversation-types'
import { LOCAL_REPORT_DELIVERY_PREFIX } from '../../local-connector-replies'

export type StubJournalController = {
  readonly journal: ConnectorReplyJournal
  readonly rows: JournalConnectorReplyRow[]
  recordUnfilledRow(
    key: ConversationKey,
    deliveryId: string,
    account: string | undefined,
    sessionId: string
  ): void
  fillAnswer(input: {
    source: ConnectorSource
    account: string
    externalId: string
    sessionId: string
    deliveryId?: string
    outcome: 'answered' | 'failed' | 'no_answer'
    prose?: string
    failure?: ConnectorFailure
    failJournalSentOnce?: boolean
  }): void
  failNextEnqueue(): void
  enqueueOfflineReport(input: {
    source: ConnectorSource
    account: string
    externalId: string
    sessionId: string
    replyId: string
    text: string
    turnId: number
  }): void
  clearOwedDeliveries(account: string): void
}

export function createStubJournal(now: () => number, onFilled?: () => void): StubJournalController {
  const rows: JournalConnectorReplyRow[] = []
  let failSentOnce = false
  let failEnqueueOnce = false
  let msgSeq = 0

  const journal: ConnectorReplyJournal = {
    read: async (sessionId?: string) =>
      sessionId ? rows.filter((row) => row.sessionId === sessionId) : [...rows],
    readOwed: async (account: string, after: string | null, limit: number) => {
      const owed = rows
        .filter((row) => row.account === account && row.fill !== undefined)
        .sort((a, b) => a.deliveryId.localeCompare(b.deliveryId))
      const filtered = after ? owed.filter((row) => row.deliveryId > after) : owed
      return filtered.slice(0, limit)
    },
    fillOutcomes: async (fills: readonly JournalConnectorReplyFill[]) => {
      for (const fill of fills) {
        const row = rows.find(
          (entry) => entry.account === fill.account && entry.deliveryId === fill.deliveryId
        )
        if (row) {
          row.fill = {
            outcome: fill.outcome,
            answerDeliveryId: fill.answerDeliveryId,
            ...(fill.prose !== undefined ? { prose: fill.prose } : {}),
            ...(fill.failure !== undefined ? { failure: fill.failure } : {}),
            filledAt: now()
          }
        }
      }
      return true
    },
    enqueueFilled: async (entry: JournalConnectorFilledReply) => {
      if (failEnqueueOnce) {
        failEnqueueOnce = false
        throw new Error('transient_sqlite_busy')
      }
      onFilled?.()
      const exists = rows.some(
        (row) => row.account === entry.account && row.deliveryId === entry.deliveryId
      )
      if (!exists) {
        rows.push({
          account: entry.account,
          deliveryId: entry.deliveryId,
          conversation: entry.conversation,
          sessionId: entry.sessionId,
          epoch: 'ep_conformance',
          messageId: `rep_${++msgSeq}`,
          queued: false,
          fill: {
            outcome: 'answered',
            answerDeliveryId: entry.deliveryId,
            prose: entry.prose,
            filledAt: entry.filledAt
          }
        })
      }
      return true
    },
    sent: async (keys: readonly JournalConnectorReplyKey[]) => {
      if (failSentOnce) {
        failSentOnce = false
        throw new Error('simulated_crash_before_journal_sent')
      }
      for (const key of keys) {
        const idx = rows.findIndex(
          (row) => row.account === key.account && row.deliveryId === key.deliveryId
        )
        if (idx !== -1) {
          rows.splice(idx, 1)
        }
      }
    }
  }

  return {
    journal,
    rows,
    recordUnfilledRow(key, deliveryId, account, sessionId) {
      if (!account) {
        return
      }
      rows.push({
        account,
        deliveryId,
        conversation: key,
        sessionId,
        epoch: 'ep_conformance',
        messageId: `msg_${++msgSeq}`,
        queued: false
      })
    },
    fillAnswer(input) {
      onFilled?.()
      if (input.failJournalSentOnce) {
        failSentOnce = true
      }
      const unfilled = input.deliveryId
        ? rows.find(
            (r) =>
              r.account === input.account &&
              r.deliveryId === input.deliveryId &&
              r.conversation.externalId === input.externalId
          )
        : rows
            .toReversed()
            .find(
              (r) =>
                r.account === input.account &&
                r.conversation.externalId === input.externalId &&
                r.fill === undefined
            )
      const deliveryId = unfilled?.deliveryId ?? input.deliveryId ?? `ans_${++msgSeq}`
      const fill = {
        outcome: input.outcome,
        answerDeliveryId: deliveryId,
        ...(input.prose !== undefined ? { prose: input.prose } : {}),
        ...(input.failure !== undefined ? { failure: input.failure } : {}),
        filledAt: now()
      }
      if (unfilled) {
        unfilled.fill = fill
      } else {
        rows.push({
          account: input.account,
          deliveryId,
          conversation: { source: input.source, externalId: input.externalId },
          sessionId: input.sessionId,
          epoch: 'ep_conformance',
          messageId: `msg_${++msgSeq}`,
          queued: false,
          fill
        })
      }
    },
    failNextEnqueue() {
      failEnqueueOnce = true
    },
    enqueueOfflineReport(input) {
      onFilled?.()
      const deliveryId = `${LOCAL_REPORT_DELIVERY_PREFIX}${input.turnId.toString(36).padStart(9, '0')}${input.replyId}`
      rows.push({
        account: input.account,
        deliveryId,
        conversation: { source: input.source, externalId: input.externalId },
        sessionId: input.sessionId,
        epoch: 'ep_conformance',
        messageId: `offline_${++msgSeq}`,
        queued: false,
        fill: {
          outcome: 'answered',
          answerDeliveryId: deliveryId,
          prose: input.text,
          filledAt: now()
        }
      })
    },
    clearOwedDeliveries(account) {
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i]?.account === account) {
          rows.splice(i, 1)
        }
      }
    }
  }
}
