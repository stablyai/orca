// Shared disconnect cleanup and per-connection reply fencing for local connectors (Lark, Telegram).
import { randomUUID } from 'node:crypto'
import type {
  JournalConnectorFilledReply,
  JournalConnectorReplyRow
} from '../../shared/agent-session/journal/journal-connector-reply'
import type { JournalConnectorDeliveryCheck } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import type { LocalGroupChatSource } from '#shared/connectors/external-conversation-link'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type DiscardableReplyJournal = ConnectorReplyJournal & {
  discardAccount?(account: string): Promise<boolean>
  delivered?(delivery: JournalConnectorDeliveryCheck): Promise<boolean>
}

const activeBindings = new Map<string, { bindingId: string; owner: object }>()

export const localReplyJournal = (): DiscardableReplyJournal | null =>
  getStructuredAgentSessionHost()?.deps.store.connectorReplies() ?? null

/** Per-host helper tracking active connection bindings and discarding outbox rows on disconnect. */
export function createLocalReplyBinding(
  prefix: LocalGroupChatSource,
  getResolveJournal?: () => (() => DiscardableReplyJournal | null) | undefined
) {
  const owner = {}
  const accountOf = (id: string) => `${prefix}:${id}`
  const journal = () => (getResolveJournal?.() ?? localReplyJournal)()
  const discard = (id: string, expected?: string | null): Promise<void> => {
    const account = accountOf(id)
    if (expected !== undefined && (activeBindings.get(account)?.bindingId ?? null) !== expected) {
      return Promise.resolve()
    }
    return discardLocalReplies(journal, account, owner)
  }
  return {
    journal,
    bind(id: string, bindingId: string | undefined): void {
      if (bindingId) {
        activeBindings.set(accountOf(id), { bindingId, owner })
      }
    },
    discard,
    async runWithDiscard(id: string, work: () => Promise<void>): Promise<void> {
      const discarding = discard(id)
      try {
        await work()
      } finally {
        await discarding
      }
    },
    clear(): void {
      for (const [account, entry] of activeBindings) {
        if (entry.owner === owner) {
          activeBindings.delete(account)
        }
      }
    }
  }
}

function stampLocalFilledReply(row: JournalConnectorFilledReply): JournalConnectorFilledReply {
  if (row.bindingId !== undefined) {
    return row
  }
  const bindingId = activeBindings.get(row.account)?.bindingId
  return bindingId ? { ...row, bindingId } : row
}

/** Writes one pre-filled local reply row stamped with the current connection's bindingId. */
export async function enqueueLocalFilledReply(
  journal: ConnectorReplyJournal | null | undefined,
  row: JournalConnectorFilledReply
): Promise<boolean> {
  if (!journal?.enqueueFilled || journal.readOnly) {
    return false
  }
  return journal.enqueueFilled(stampLocalFilledReply(row))
}

/** Drops every pending (open and filled) outbox row for a deliberately disconnected local connector account. */
export async function discardLocalReplies(
  resolveJournal: (() => DiscardableReplyJournal | null) | undefined,
  account: string,
  owner?: object
): Promise<void> {
  if (owner) {
    activeBindings.set(account, { bindingId: `disconnected:${randomUUID()}`, owner })
  }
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

/** Drops drained rows stamped with an older connection's installationId; null when this drain is no longer current. */
export async function dropStaleBindingReplies(
  journal: ConnectorReplyJournal,
  rows: JournalConnectorReplyRow[],
  activeBindingId?: string,
  isCurrent?: () => boolean
): Promise<JournalConnectorReplyRow[] | null> {
  if (isCurrent && !isCurrent()) {
    return null
  }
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
