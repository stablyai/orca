import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { audioDisplayBlocks } from '../../../../shared/native-chat/media/native-chat-audio'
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
// Version 3 adds a delivery requirement, with no DDL. Publish it only when
// recording audio in the writer transaction. Version 2 readers otherwise open
// the same journal and can publish raw WAVs or dispatch a partial message.
export const AUDIO_JOURNAL_VERSION = 3

export function protectAudioJournal(db: Database.Database): void {
  if (Number(db.pragma('user_version', { simple: true })) < AUDIO_JOURNAL_VERSION) {
    db.pragma(`user_version = ${AUDIO_JOURNAL_VERSION}`)
  }
}

/** The domain database starts at one frozen schema; shipped source formats import separately. */
export function migrateJournalDomainSchema(db: Database.Database): void {
  const stored = Number(db.pragma('user_version', { simple: true }))
  if (stored > AUDIO_JOURNAL_VERSION) {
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

export function protectAudioBody(
  db: Database.Database,
  body: AgentJournalMessageItem
): AgentJournalMessageItem {
  const blocks = audioDisplayBlocks(body.blocks)
  if (blocks === body.blocks) {
    return body
  }
  protectAudioJournal(db)
  return { ...body, blocks }
}
