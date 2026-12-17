import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'

const PAGE_SIZE = 50
export type FilledRow = JournalConnectorReplyRow & {
  fill: NonNullable<JournalConnectorReplyRow['fill']>
}

// Select membership once, then fetch prose in bounded pages. A fill that arrives
// during this drain has no indexed IDs and will be delivered by the next drain.
export async function* owedWeComAnswers(
  journal: ConnectorReplyJournal,
  account: string,
  active: () => boolean
): AsyncGenerator<{ first: FilledRow; ids: string[] }> {
  const groups = new Map<string, string[]>()
  const snapshot = journal.readAnswerIndex
    ? await journal.readAnswerIndex(account)
    : (await journal.readOwed(account, null, Number.MAX_SAFE_INTEGER)).flatMap((row) =>
        row.account === account && row.fill
          ? [
              {
                deliveryId: row.deliveryId,
                externalId: row.conversation.externalId,
                source: row.conversation.source,
                answerDeliveryId: row.fill.answerDeliveryId
              }
            ]
          : []
      )
  for (const row of snapshot) {
    if (row.source !== 'wecom') {
      continue
    }
    const key = JSON.stringify([row.externalId, row.answerDeliveryId])
    const ids = groups.get(key)
    if (ids) {
      ids.push(row.deliveryId)
    } else {
      groups.set(key, [row.deliveryId])
    }
  }
  let after: string | null = null
  while (groups.size && active()) {
    const page = await journal.readOwed(account, after, PAGE_SIZE)
    for (const row of page) {
      if (!active()) {
        return
      }
      if (row.account !== account || row.conversation.source !== 'wecom' || !row.fill) {
        continue
      }
      const key = JSON.stringify([row.conversation.externalId, row.fill.answerDeliveryId])
      const ids = groups.get(key)
      if (ids?.[0] === row.deliveryId) {
        groups.delete(key)
        yield { first: { ...row, fill: row.fill }, ids }
      }
    }
    if (!groups.size || page.length < PAGE_SIZE) {
      return
    }
    after = page.at(-1)!.deliveryId
  }
}
