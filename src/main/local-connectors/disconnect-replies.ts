// Shared disconnect cleanup and per-connection reply fencing for local connectors (Lark, Telegram).
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type DiscardableReplyJournal = ConnectorReplyJournal & {
  discardAccount?(account: string): Promise<boolean>
}

export const localReplyJournal = (): DiscardableReplyJournal | null =>
  getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null

/** Drops every pending (open and filled) outbox row for a deliberately disconnected local connector account. */
export async function discardLocalReplies(
  resolveJournal: (() => DiscardableReplyJournal | null) | undefined,
  account: string
): Promise<void> {
  const journal = (resolveJournal ?? localReplyJournal)()
  if (!journal || journal.readOnly || !journal.discardAccount) {
    return
  }
  try {
    await journal.discardAccount(account)
  } catch (error: unknown) {
    console.warn(
      '[local-connector] failed to discard pending replies on disconnect',
      account,
      error
    )
  }
}

/** Drops drained rows stamped with an older connection's installationId so late answers never replay. */
export async function dropStaleBindingReplies(
  journal: ConnectorReplyJournal,
  rows: JournalConnectorReplyRow[],
  activeBindingId?: string
): Promise<JournalConnectorReplyRow[]> {
  if (!activeBindingId) {
    return rows
  }
  const stale = rows.filter((r) => r.bindingId !== undefined && r.bindingId !== activeBindingId)
  if (stale.length === 0) {
    return rows
  }
  await journal.sent(stale.map(({ account, deliveryId }) => ({ account, deliveryId })))
  const staleIds = new Set(stale.map((r) => r.deliveryId))
  return rows.filter((r) => !staleIds.has(r.deliveryId))
}
