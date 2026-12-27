import { memoryJournalMap } from '../in-memory/journal-memory-collections'
import {
  detachJournalNativePrefix,
  restoreJournalNativeState
} from '../input-order/journal-input-conversion'
import type { JournalReducerState } from '../projection/journal-reducer'
import { JournalOutcomeFold } from './journal-outcome-codec'
import type { JournalOutcomeSource } from './journal-outcome-format'
import type Database from '../../../sqlite/sync-database'
import type { JournalOutcomeItemAdmission } from '../items/journal-outcome-item-provenance'

export type JournalOutcomeReadOptions = {
  admitItem?: JournalOutcomeItemAdmission
}

// The key index orders each key's records newest first, so a range seek past the last key read lands
// on the next key's newest record: one indexed seek per key, whatever its revisions number.
export const JOURNAL_NEWEST_OUTCOME_SQL = `SELECT seq, field, entry_key, format, ordinal, value_json,
  deleted FROM journal_outcomes WHERE generation = ? AND (field, entry_key) > (?, ?) AND seq <= ?
  ORDER BY field, entry_key, seq DESC LIMIT 1`

/** Folds each key's newest record, deletions included, over `baseline`, the chat's folded input
 * prefix when it has one. Superseded revisions are never read: they no longer shape the chat. */
export function readJournalOutcomes(
  db: Database.Database,
  sessionId: string,
  epoch: string,
  source: JournalOutcomeSource,
  baseline?: JournalReducerState,
  options?: JournalOutcomeReadOptions
): JournalReducerState {
  const newest = db.prepare(JOURNAL_NEWEST_OUTCOME_SQL)
  const recoveries = [...(baseline ? memoryJournalMap(baseline.queue.cards).values() : [])].flatMap(
    (card) => (card.recovers ? [{ id: card.messageId, recovers: card.recovers }] : [])
  )
  const prefix = detachJournalNativePrefix(baseline)
  const fold = new JournalOutcomeFold(
    options?.admitItem && { generation: source.generation, admit: options.admitItem }
  )
  let after = { field: '', key: '' }
  for (;;) {
    const row = newest.get(source.generation, after.field, after.key, source.through)
    if (!row) {
      const state = fold.finish(sessionId, epoch, source.through, baseline)
      // Tail values omit derived recovery links; only the same raw-prefix incarnation inherits one.
      for (const { id, recovers } of recoveries) {
        const card = state.queue.cards.get(id)
        if (card && !fold.replaced('queue.cards', id)) {
          card.recovers = recovers
        }
      }
      restoreJournalNativeState(db, state, source.format, fold, prefix, source)
      return state
    }
    const value = fold.add(row)
    after = { field: value.field, key: value.key }
  }
}
