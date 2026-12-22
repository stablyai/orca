import type Database from '../../../sqlite/sync-database'
import { runJournalTransaction } from './journal-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './journal-domain-schema-001'
import { ensureJournalConnectorRepliesSchema } from '../connector-replies/journal-connector-replies-schema'
import { ensureJournalRetirePending } from './journal-retire-pending'
import { ensureJournalTextTailTable } from './journal-text-tail-schema'
import { ensureJournalLookupIndexes } from './journal-submission-window-indexes'
import { ensureJournalPromptEligibility } from './journal-prompt-eligibility'
import { ensureRewindCheckpointsTable } from '../../checkpoints/rewind-checkpoint-sqlite'
import { ensureJournalQueueHoldColumns } from './journal-queue-hold-columns'
import { ensureAgentSessionBackgroundTable } from '../../../runtime/agent-session/records/agent-session-background-meta'

export const JOURNAL_DOMAIN_SCHEMA_VERSION = 2

/** The domain database starts at one frozen schema; shipped source formats import separately. */
export function migrateJournalDomainSchema(db: Database.Database): void {
  const stored = Number(db.pragma('user_version', { simple: true }))
  if (stored > JOURNAL_DOMAIN_SCHEMA_VERSION) {
    throw new Error('journal domain schema is newer than this writer')
  }
  if (stored < JOURNAL_DOMAIN_SCHEMA_VERSION) {
    runJournalTransaction(db, () => {
      if (stored < 1) {
        db.exec(JOURNAL_DOMAIN_SCHEMA_001)
      } else if (stored === 1) {
        db.exec('ALTER TABLE journal_items ADD COLUMN wire_version INTEGER')
      }
      db.pragma(`user_version = ${JOURNAL_DOMAIN_SCHEMA_VERSION}`)
    })
  }
  ensureJournalAdditiveColumns(db)
  ensureJournalQueueHoldColumns(db)
  ensureJournalTextTailTable(db)
  ensureJournalLookupIndexes(db, stored < 1)
  ensureJournalPromptEligibility(db)
  ensureJournalConnectorRepliesSchema(db)
  ensureRewindCheckpointsTable(db)
  ensureAgentSessionBackgroundTable(db)
  ensureJournalRetirePending(db, (run) => runJournalTransaction(db, run))
}

const ADDITIVE_COLUMNS = [
  ['journal_items', 'launch_account_json', 'TEXT'],
  ['journal_items', 'output_blob', 'BLOB'],
  ['journal_items', 'wire_blob', 'BLOB'],
  ['journal_items', 'item_owner_json', 'TEXT'],
  ['journal_queue_cards', 'item_owner_json', 'TEXT'],
  // A rollback sees protected queue entries as withdrawn. Older writers name columns
  // explicitly, so ordinary rows continue to follow state on both versions.
  ['journal_queue_cards', 'daybreak_state', 'TEXT'],
  [
    'journal_queue_cards',
    'queue_state',
    'TEXT GENERATED ALWAYS AS (coalesce(daybreak_state,state)) VIRTUAL'
  ]
] as const

/** Added without a user_version change: released builds name their columns and never read them. */
function ensureJournalAdditiveColumns(db: Database.Database): void {
  for (const [table, column, type] of ADDITIVE_COLUMNS) {
    const present = db
      .prepare(`SELECT 1 FROM pragma_table_xinfo('${table}') WHERE name='${column}'`)
      .get()
    if (!present) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
    }
  }
}
