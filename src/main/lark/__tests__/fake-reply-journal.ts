// An in-memory reply outbox: what Orca owes a chat, gone once sent.
import type { JournalConnectorReplyRow } from '../../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../../connector-cloud/connector-reply-outbox'

export function makeFakeJournal() {
  const rows: JournalConnectorReplyRow[] = []
  const journal: ConnectorReplyJournal = {
    read: async (_sessionId, options) =>
      rows.filter(
        (r) =>
          (!options?.keys ||
            options.keys.some((k) => k.account === r.account && k.deliveryId === r.deliveryId)) &&
          (!options?.unfilledOnly || !r.fill)
      ),
    // By delivery id and one page at a time, as the real journal reads them.
    readOwed: async (account, after, limit) =>
      rows
        .filter((r) => r.account === account && r.fill && (!after || r.deliveryId > after))
        .sort((a, b) => (a.deliveryId < b.deliveryId ? -1 : 1))
        .slice(0, limit),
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
