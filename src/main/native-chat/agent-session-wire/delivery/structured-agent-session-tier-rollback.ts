import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type { JournalWriterCommit } from '../../agent-session-journal/writing/journal-writer-changes'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'

type Restore = () => Promise<void>

// Only the live journal that claimed this correction can settle its change. A retry has a new ID.
const pending = new WeakMap<AgentSessionJournal, Map<string, Restore>>()

export function trackCodexTierChange(
  journal: AgentSessionJournal,
  clientMessageId: string,
  restore?: Restore
): Restore | undefined {
  if (!restore) {
    return undefined
  }
  const changes = pending.get(journal) ?? new Map<string, Restore>()
  pending.set(journal, changes)
  changes.set(clientMessageId, restore)
  return async () => {
    if (changes.delete(clientMessageId)) {
      await restore()
    }
  }
}

/** A committed claim or a lost reply still leaves delivery open. Only a final refusal undoes it. */
export function settleCodexTierChanges(
  journal: AgentSessionJournal,
  commit: JournalWriterCommit,
  logger: StructuredAgentSessionLogger
): void {
  const changes = pending.get(journal)
  if (!changes?.size) {
    return
  }
  for (const receipt of commit.publication?.receipts ?? []) {
    changes.delete(receipt.clientMessageId)
  }
  for (const { clientMessageId, state } of commit.publication?.promptDispatches ?? []) {
    const restore = changes.get(clientMessageId)
    if (!restore || (state !== 'accepted' && state !== 'rejected')) {
      continue
    }
    changes.delete(clientMessageId)
    if (state === 'rejected') {
      // The adapter invalidates eligibility synchronously and wakes the queue after confirmation.
      void restore().catch((error: unknown) =>
        logger.warn('restoring Codex speed after a rejected correction failed', {
          scope: 'codex-tier-rollback',
          sessionId: journal.identity.sessionId,
          error
        })
      )
    }
  }
}
