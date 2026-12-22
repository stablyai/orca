// An in-memory reply outbox: what Orca owes a chat, gone once sent.
import type { JournalConnectorReplyRow } from '../../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../../connector-cloud/connector-reply-outbox'

export function makeFakeJournal() {
  const rows: JournalConnectorReplyRow[] = []
  const journal: ConnectorReplyJournal = {
    read: async () => [...rows],
    readOwed: async (account) => rows.filter((r) => r.account === account && r.fill !== undefined),
    fillOutcomes: async () => true,
    enqueueFilled: async (row) => {
      const { account, deliveryId, conversation, sessionId, ...fill } = row
      rows.push({
        account,
        deliveryId,
        conversation,
        sessionId,
        epoch: 'ep_1',
        messageId: `m_${deliveryId}`,
        queued: false,
        fill: { ...fill, outcome: 'answered', answerDeliveryId: deliveryId }
      })
      return true
    },
    sent: async (keys) => {
      for (const k of keys) {
        const idx = rows.findIndex((r) => r.account === k.account && r.deliveryId === k.deliveryId)
        if (idx !== -1) {
          rows.splice(idx, 1)
        }
      }
    }
  }
  return { journal, rows }
}
