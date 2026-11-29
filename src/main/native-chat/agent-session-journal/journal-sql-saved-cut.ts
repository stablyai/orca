import { lstatSync } from 'node:fs'
import Database from '../../sqlite/sync-database'
import type { HostUsageLimitCut } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import { journalPragmaNumber } from './database/journal-database'
import { JOURNAL_LEGACY_SOURCE_DAMAGED } from './database/journal-legacy-source-damage'
import { captureJournalLegacySourceReceipt } from './database/journal-legacy-source-capture'
import {
  journalLegacyChatRevisionKey,
  journalLegacyCopySourceKey,
  journalLegacyFailureKey,
  journalLegacyPendingCopyKey,
  journalLegacyRequiredTables
} from './database/journal-legacy-source'
import {
  JOURNAL_LEGACY_SOURCE_RECEIPT,
  JOURNAL_LEGACY_SOURCE_RECEIPT_VERSION,
  sameJournalLegacySource
} from './database/journal-legacy-source-receipt'
import { JOURNAL_LEGACY_REVISIONS_KEPT } from './database/journal-legacy-reconcile'
import {
  JOURNAL_LEGACY_COMPARE,
  JOURNAL_LEGACY_COPY_DUE,
  readMeta
} from './database/journal-legacy-reconcile-marks'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { readJournalSqlUsageLimitCut } from './journal-sql-status-cuts'

export type JournalSqlSavedCut =
  | { kind: 'cut'; cut: HostUsageLimitCut }
  | { kind: 'empty' }
  | { kind: 'unavailable' }
  | { kind: 'prepare' }

const EMPTY = { kind: 'empty' } as const
const UNAVAILABLE = { kind: 'unavailable' } as const

const SESSION_TABLES = {
  journal_sessions: ['session_id', 'workspace_id', 'epoch'],
  journal_rows: ['session_id', 'epoch', 'seq', 'ts', 'row_json'],
  journal_repairs: ['session_id', 'epoch', 'content_from', 'repaired_at'],
  journal_imports: ['session_id', 'epoch', 'tip'],
  journal_set_aside: ['session_id', 'epoch', 'tip'],
  queued_messages: ['session_id', 'message_id', 'position', 'body_json', 'state'],
  queued_message_pauses: ['session_id', 'reason', 'epoch', 'sequence', 'recorded_at'],
  journal_outcome_epochs: ['session_id', 'epoch', 'generation', 'format', 'through_seq', 'prefix_seq']
}

const NEVER_COPIED = JSON.stringify({
  ...JOURNAL_LEGACY_SOURCE_RECEIPT_VERSION,
  disposition: 'no-source-at-initialization'
})

const STAGED_TABLES = [
  'journal_items', 'journal_item_tombstones', 'journal_item_aliases', 'journal_submission_attempts',
  'journal_send_receipts', 'journal_queue_cards', 'journal_settlements', 'journal_input_end_observations',
  'journal_provider_activity', 'journal_removed_turns', 'journal_queue_clear_members'
]

/** This read proves absence independently of opening or recovering a saved conversation. */
export class JournalSqlSavedCuts {
  private original?: { receipt: string; source: Database.Database; absent: (id: string) => boolean }

  constructor(private readonly filename: string) {}

  close(): void {
    this.original?.source.close()
    this.original = undefined
  }

  read(db: Database.Database, id: string): JournalSqlSavedCut {
    db.exec('BEGIN')
    try {
      const result = this.inSnapshot(db, id)
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  private inSnapshot(db: Database.Database, id: string): JournalSqlSavedCut {
    const head = db.prepare('SELECT epoch FROM journal_chat_state WHERE session_id=?').get(id)
    if (typeof head?.epoch === 'string') {
      const cut = readJournalSqlUsageLimitCut(new JournalSqlStatusContext(new JournalSqlScope(db, id, head.epoch)))
      return cut ? { kind: 'cut', cut } : EMPTY
    }
    if (head) {
      return { kind: 'prepare' }
    }
    if (
      STAGED_TABLES.some((table) =>
        db.prepare(`SELECT 1 FROM ${table} WHERE session_id=? LIMIT 1`).get(id)
      ) ||
      [
        journalLegacyCopySourceKey(id), journalLegacyPendingCopyKey(id), journalLegacyFailureKey(id),
        journalLegacyChatRevisionKey(id), `${JOURNAL_LEGACY_COMPARE}${id}`, `${JOURNAL_LEGACY_COPY_DUE}${id}`,
        JOURNAL_LEGACY_SOURCE_DAMAGED
      ].some((key) => readMeta(db, key) !== undefined) ||
      readMeta(db, JOURNAL_LEGACY_REVISIONS_KEPT) !== '1'
    ) {
      return UNAVAILABLE
    }
    const saved = readMeta(db, JOURNAL_LEGACY_SOURCE_RECEIPT)
    const current = captureJournalLegacySourceReceipt(this.filename)
    if (current.disposition === 'no-source-at-initialization') {
      return saved === NEVER_COPIED && this.noOriginalFiles() ? EMPTY : UNAVAILABLE
    }
    if (!sameJournalLegacySource(saved, current)) {
      return UNAVAILABLE
    }
    const receipt = JSON.stringify(current)
    const original = this.openOriginal(receipt)
    if (!original || !original.absent(id)) {
      return UNAVAILABLE
    }
    return sameJournalLegacySource(receipt, captureJournalLegacySourceReceipt(this.filename))
      ? EMPTY
      : UNAVAILABLE
  }

  private noOriginalFiles(): boolean {
    return ['', '-wal', '-shm', '-journal'].every(
      (suffix) => !lstatSync(`${this.filename}${suffix}`, { throwIfNoEntry: false })
    )
  }

  private openOriginal(receipt: string): JournalSqlSavedCuts['original'] {
    if (this.original?.receipt === receipt) {
      return this.original
    }
    this.original?.source.close()
    this.original = undefined
    const source = new Database(this.filename, { readonly: true, fileMustExist: true, timeout: 5000 })
    let keep = false
    try {
      const absent = prepareOriginalAbsence(source)
      if (absent) {
        this.original = { receipt, source, absent }
        keep = true
      }
      return this.original
    } finally {
      if (!keep) {
        source.close()
      }
    }
  }
}

function prepareOriginalAbsence(source: Database.Database): ((id: string) => boolean) | undefined {
  const version = journalPragmaNumber(source, 'user_version')
  const required = journalLegacyRequiredTables(version)
  const present = new Set(source.prepare("SELECT name FROM main.sqlite_schema WHERE type='table'").all().map((row) => row.name))
  if (required.length === 0 || required.some((table) => !present.has(table))) {
    return undefined
  }
  const columns = (table: string) => source.prepare(`PRAGMA main.table_info(${table})`).all()
  const probes = []
  for (const [table, names] of Object.entries(SESSION_TABLES)) {
    if (!present.has(table)) {
      continue
    }
    const shape = columns(table)
    if (!names.every((name) => shape.some((column) => column.name === name)) ||
        !shape.some((column) => column.name === 'session_id' && column.pk === 1)) {
      return undefined
    }
    probes.push(source.prepare(`SELECT 1 FROM main.${table} WHERE session_id=? LIMIT 1`))
  }
  const footprint = new Set<unknown>()
  const generations = present.has('journal_outcome_generations')
  const outcomes = present.has('journal_outcomes')
  if (generations || outcomes || present.has('journal_outcome_epochs')) {
    if (!generations || !outcomes || !present.has('journal_outcome_epochs') ||
        !['generation', 'session_id', 'epoch'].every((name) =>
          columns('journal_outcome_generations').some((column) => column.name === name)) ||
        !columns('journal_outcomes').some((column) => column.name === 'generation' && column.pk === 1)) {
      return undefined
    }
    // Old generations have no index by chat. Account for them once per named source generation.
    for (const row of source.prepare('SELECT DISTINCT session_id FROM main.journal_outcome_generations').iterate()) {
      footprint.add(row.session_id)
    }
  }
  return (id) => !footprint.has(id) && probes.every((probe) => probe.get(id) === undefined)
}
