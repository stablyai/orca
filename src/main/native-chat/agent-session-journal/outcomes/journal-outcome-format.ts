import { readJournalSessionEpoch } from '../durable-rows/journal-row-table'
import {
  AgentSessionJournalError,
  JournalOutcomeDecodeError
} from '../writing/journal-write-guards'
import type Database from '../../../sqlite/sync-database'

/** The newest record format this build reads, and the one it writes. Each stored record carries its
 * own format; older formats keep their frozen decoders and are never rewritten. */
export const JOURNAL_OUTCOME_FORMAT = 3
/** Builds before outcome records refuse a row of this version wherever it sits in the epoch.
 * Under this version, how the input rows before the marker fold into keys and values is frozen: the
 * tail's records were written over that reading. A build that reads old rows into different keys or
 * values must key the new reading off a new marker version; a prefix key read twice under two
 * names, or a key the tail deleted coming back, is never intended behavior. */
export const JOURNAL_OUTCOME_MARKER_VERSION = 6
/** `prefix` counts the epoch's frozen input rows; the marker row sits right after them and outcome
 * records start at its sequence. `format` is the highest record format the epoch holds. */
export type JournalOutcomeSource = {
  generation: number
  through: number
  format: number
  prefix: number
  marker: 5 | 6
}

export function ensureJournalOutcomeTables(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS journal_outcome_generations (
    generation INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, epoch TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS journal_outcome_epochs (
    session_id TEXT PRIMARY KEY, epoch TEXT NOT NULL, generation INTEGER NOT NULL,
    format INTEGER NOT NULL, through_seq INTEGER NOT NULL, prefix_seq INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS journal_outcomes (
    generation INTEGER NOT NULL, seq INTEGER NOT NULL, field TEXT NOT NULL,
    entry_key TEXT NOT NULL, format INTEGER NOT NULL, ordinal TEXT NOT NULL,
    value_json TEXT NOT NULL, deleted INTEGER NOT NULL,
    PRIMARY KEY (generation, seq, field, entry_key)
  );
  CREATE INDEX IF NOT EXISTS journal_outcome_keys ON journal_outcomes
    (generation, field, entry_key, seq DESC)`)
}

/** Every owning mutation calls this inside its transaction, before changing the epoch. Null means
 * an input-only epoch, read as main reads it; a format this build does not know refuses as newer. */
export function journalOutcomeSource(
  db: Database.Database,
  sessionId: string,
  epoch: string
): JournalOutcomeSource | null {
  return readOutcomeSource(db, sessionId, epoch)
}

function readOutcomeSource(
  db: Database.Database,
  sessionId: string,
  epoch: string
): JournalOutcomeSource | null {
  if (readJournalSessionEpoch(db, sessionId) !== epoch) {
    throw new AgentSessionJournalError('journal_row_rejected', 'the chat epoch changed')
  }
  const source = db
    .prepare(
      `SELECT generation, format, through_seq, prefix_seq FROM journal_outcome_epochs
    WHERE session_id = ? AND epoch = ?`
    )
    .get(sessionId, epoch)
  if (!source) {
    return null
  }
  const { generation, format, through_seq: through, prefix_seq: prefix } = source
  if (
    typeof generation !== 'number' ||
    typeof format !== 'number' ||
    typeof through !== 'number' ||
    typeof prefix !== 'number'
  ) {
    throw new JournalOutcomeDecodeError('invalid journal outcome source')
  }
  if (format > JOURNAL_OUTCOME_FORMAT) {
    throw new AgentSessionJournalError('journal_read_only', 'the chat uses a newer outcome format')
  }
  // Only the marker follows the prefix: a row after it is no row this build writes.
  const [marker, after] = db
    .prepare(`SELECT seq, row_json FROM journal_rows WHERE session_id = ? AND epoch = ? AND seq > ?
      ORDER BY seq LIMIT 2`)
    .all(sessionId, epoch, prefix)
  if (after) {
    throw new AgentSessionJournalError('journal_read_only', 'the chat holds a newer row')
  }
  const version = marker?.seq === prefix + 1 ? markerVersion(marker.row_json) : null
  if (typeof version === 'number' && version > JOURNAL_OUTCOME_MARKER_VERSION) {
    throw new AgentSessionJournalError('journal_read_only', 'the chat uses a newer marker')
  }
  if (version !== 5 && version !== 6) {
    throw new JournalOutcomeDecodeError('missing journal outcome marker')
  }
  return { generation, format, through, prefix, marker: version === 6 ? 6 : 5 }
}

function markerVersion(json: unknown): unknown {
  try {
    const parsed: unknown = typeof json === 'string' ? JSON.parse(json) : null
    return typeof parsed === 'object' && parsed !== null && 'v' in parsed ? parsed.v : null
  } catch {
    return null
  }
}
