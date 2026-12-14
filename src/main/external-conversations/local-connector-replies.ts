import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { outcomeSentence } from '../connector-cloud/connector-reply-outcome-sentence'

type Filled = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export function localReplyText({ outcome, prose, toolsRan }: Filled['fill']): string | null {
  if (outcome === 'quiet' || outcome === 'unattributed' || outcome === 'stop_covered') {
    return null
  }
  return outcome === 'answered' && prose ? prose : outcomeSentence(outcome, 'Orca', toolsRan)
}

export async function drainLocalReplies(
  journal: ConnectorReplyJournal,
  account: string,
  source: string,
  page: JournalConnectorReplyRow[],
  deliver: (first: Filled, ids: string[]) => Promise<boolean>,
  onFailure?: (error: unknown) => void
): Promise<void> {
  const groups = new Map<string, Filled[]>()
  for (const row of page) {
    if (row.account !== account || row.conversation.source !== source || !row.fill) {
      continue
    }
    const key = `${row.conversation.externalId}\0${row.fill.answerDeliveryId}`
    groups.set(key, [...(groups.get(key) ?? []), { ...row, fill: row.fill }])
  }
  for (const group of groups.values()) {
    const ids = group.map((row) => row.deliveryId)
    try {
      if (await deliver(group[0], ids)) {
        await journal.sent(ids.map((deliveryId) => ({ account, deliveryId })))
      }
    } catch (error) {
      if (!onFailure) {
        throw error
      }
      onFailure(error)
    }
  }
}
