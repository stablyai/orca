import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'

const PAGE_SIZE = 50
export type FilledRow = JournalConnectorReplyRow & {
  fill: NonNullable<JournalConnectorReplyRow['fill']>
}

function answerKey(row: JournalConnectorReplyRow, account: string): string | null {
  return row.account === account && row.conversation.source === 'wecom' && row.fill
    ? JSON.stringify([row.conversation.externalId, row.fill.answerDeliveryId])
    : null
}

// Delivery IDs, not answer IDs, order the journal. Index the IDs across all pages before
// sending anything. Keep only the first page of prose and re-read later pages by cursor.
export async function* owedWeComAnswers(
  journal: ConnectorReplyJournal,
  account: string,
  active: () => boolean
): AsyncGenerator<{ first: FilledRow; ids: string[] }> {
  const groups = new Map<string, string[]>()
  const firstPage = await journal.readOwed(account, null, PAGE_SIZE)
  let page = firstPage
  while (active()) {
    for (const row of page) {
      const key = answerKey(row, account)
      if (key === null) {
        continue
      }
      const ids = groups.get(key)
      if (ids) {
        ids.push(row.deliveryId)
      } else {
        groups.set(key, [row.deliveryId])
      }
    }
    if (page.length < PAGE_SIZE) {
      break
    }
    page = await journal.readOwed(account, page.at(-1)!.deliveryId, PAGE_SIZE)
  }
  page = firstPage
  while (active()) {
    for (const row of page) {
      if (!active()) {
        return
      }
      const key = answerKey(row, account)
      if (!key || !row.fill) {
        continue
      }
      const ids = groups.get(key)
      if (ids?.[0] === row.deliveryId) {
        groups.delete(key)
        yield { first: { ...row, fill: row.fill }, ids }
      }
    }
    if (!groups.size || page.length < PAGE_SIZE) {
      return
    }
    page = await journal.readOwed(account, page.at(-1)!.deliveryId, PAGE_SIZE)
  }
}
