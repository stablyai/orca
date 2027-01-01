import type Database from '../../../sqlite/sync-database'
import { runJournalTransaction } from './journal-database'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './journal-domain-schema-001'
import { ensureJournalConnectorRepliesSchema } from '../connector-replies/journal-connector-replies-schema'
import { ensureJournalRetirePending } from './journal-retire-pending'
import { ensureJournalTextTailTable } from './journal-text-tail-schema'
import { ensureJournalLookupIndexes } from './journal-submission-window-indexes'
import { ensureJournalOutlineTriggers } from './journal-outline-triggers'
import { ensureJournalPromptEligibility } from './journal-prompt-eligibility'
import { ensureRewindCheckpointsTable } from '../../checkpoints/rewind-checkpoint-sqlite'
import { ensureJournalQueueHoldColumns } from './journal-queue-hold-columns'
import { ensureAgentSessionBackgroundTable } from '../../../runtime/agent-session/records/agent-session-background-meta'
import { ensureAgentSessionPastConversationsTable } from '../../../runtime/agent-session/records/agent-session-past-conversation-rows'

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
  ensureJournalOutlineTriggers(db)
  ensureJournalConnectorRepliesSchema(db)
  ensureRewindCheckpointsTable(db)
  retireDraftFolderCheckpoints(db)
  ensureAgentSessionBackgroundTable(db)
  ensureAgentSessionPastConversationsTable(db)
  ensureJournalRetirePending(db, (run) => runJournalTransaction(db, run))
}

function retireDraftFolderCheckpoints(db: Database.Database): void {
  const draft = db
    .prepare(
      "SELECT 1 FROM pragma_table_info('journal_rewind_checkpoints') WHERE name='folder_baseline'"
    )
    .get()
  if (!draft) {
    return
  }
  const secureDelete = db.pragma('secure_delete', { simple: true })
  db.pragma('secure_delete = ON')
  try {
    runJournalTransaction(db, () => {
      // Git capture and cleanup debt always carry a ref, even when their directory no longer exists.
      db.exec(`DELETE FROM journal_rewind_checkpoints
        WHERE checkpoint_ref='' AND git_common_dir IS NULL AND wsl_distro IS NULL
          AND (status IN ('folder-ready', 'deleting') OR folder_baseline IS NOT NULL);
        ALTER TABLE journal_rewind_checkpoints DROP COLUMN folder_baseline`)
    })
  } finally {
    db.pragma(`secure_delete = ${secureDelete === 2 ? 'FAST' : secureDelete === 1 ? 'ON' : 'OFF'}`)
  }
}

const ADDITIVE_COLUMNS = [
  ['journal_items', 'launch_account_json', 'TEXT'],
  ['journal_items', 'output_blob', 'BLOB'],
  ['journal_items', 'wire_blob', 'BLOB'],
  ['journal_items', 'item_owner_json', 'TEXT'],
  ['journal_queue_cards', 'item_owner_json', 'TEXT']
] as const

/** Added without a user_version change: released builds name their columns and never read them. */
function ensureJournalAdditiveColumns(db: Database.Database): void {
  for (const [table, column, type] of ADDITIVE_COLUMNS) {
    const present = db
      .prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name='${column}'`)
      .get()
    if (!present) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
    }
  }
}
