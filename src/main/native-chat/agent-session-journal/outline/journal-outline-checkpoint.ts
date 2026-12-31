import type { AgentSessionConversationOutlineEntry } from '#shared/agent-session/view/messages/agent-session-conversation-outline'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type Database from '../../../sqlite/sync-database'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import type { JournalDomainEventChanges } from '../database/journal-domain-schema'
import type { JournalOutlineSource } from './journal-domain-outline-source'

// Version 5 holds only finished questions; earlier versions held the whole outline at one position.
const OUTLINE_CACHE_VERSION = 5
/** Never a real revision, so an older build cannot take a finished part for a whole outline. */
const FINISHED_PART = -1
const MIN_ROWS_BETWEEN_SAVES = 64

type JournalOutlineRow = { sequence: number; ordinal: number; source: JournalOutlineSource }
type JournalOutlineSend = { ordinal: number; submission: AgentJournalSubmission }
export type JournalOutlineRows = { rows: JournalOutlineRow[]; sends: JournalOutlineSend[] }

/** Every question placed at or before `sequence`, none of which can change without being forgotten. */
export type SavedJournalOutline = {
  sequence: number
  rowOrdinal: number
  sendOrdinal: number
  entries: AgentSessionConversationOutlineEntry[]
}

type JournalOutlineRead = {
  read: JournalOutlineRows
  entries: readonly AgentSessionConversationOutlineEntry[]
  /** The finished part this read continues from; absent when it read the whole chat. */
  base: SavedJournalOutline | undefined
  saved: SavedJournalOutline | undefined
}

export type JournalOutlineCache = {
  sessionId: string
  epoch: string
  readSequence: number
  sequence: number
  rowOrdinal: number
  json: string
}

export function readSavedJournalOutline(scope: JournalSqlScope): SavedJournalOutline | undefined {
  const row = scope.db
    .prepare(`SELECT source_sequence,outline_json FROM journal_outline_cache
    WHERE session_id=? AND epoch=? AND source_revision=${FINISHED_PART}`)
    .get(...scope.prefix)
  if (!row) {
    return undefined
  }
  try {
    const { cacheVersion, ...saved } = scope.decode<
      Omit<SavedJournalOutline, 'sequence'> & { cacheVersion?: number }
    >(row.outline_json)
    return cacheVersion === OUTLINE_CACHE_VERSION
      ? { ...saved, sequence: Number(row.source_sequence) }
      : undefined
  } catch {
    // A damaged row is rebuilt from the chat itself.
    return undefined
  }
}

function openedBy({ source: { item } }: JournalOutlineRow): string | undefined {
  return item.body.kind === 'turn' ? item.body.userItemId : undefined
}

const isAsked = ({ source: { item } }: JournalOutlineRow) =>
  item.body.kind === 'message' && item.body.role === 'user'

/** A turn may name its message by the ID the provider gave it; the first send holding it counts. */
const sentAs = (sends: readonly JournalOutlineSend[]) =>
  new Map(
    sends
      .toReversed()
      .map(({ submission }) => [
        submission.providerItemId,
        agentJournalSubmissionKey(submission.clientMessageId)
      ])
  )

const recordsTurns = (rows: readonly JournalOutlineRow[]) =>
  rows.some(({ source }) => source.item.turnScope !== undefined)

/** Whether these rows depend on nothing older, so no saved question gains a reply or a steer. */
export function journalOutlineRowsStandAlone({ rows, sends }: JournalOutlineRows): boolean {
  const ids = new Set(rows.map((row) => row.source.item.itemId))
  const aliases = sentAs(sends)
  let asked = false
  return (
    recordsTurns(rows) &&
    rows.every((row) => {
      const { body, turnScope } = row.source.item
      asked ||= isAsked(row)
      const opener = openedBy(row)
      return (
        (turnScope?.kind !== 'turn' || ids.has(turnScope.turnItemId)) &&
        // A turn that names no message belongs to the nearest one before it.
        (opener === undefined
          ? asked || body.kind !== 'turn'
          : ids.has(opener) || ids.has(aliases.get(opener) ?? ''))
      )
    })
  )
}

/** Covers everything before the message that opened the newest turn, if nothing there is still open. */
export function planJournalOutlineCache(
  { sessionId, epoch }: JournalSqlScope,
  readSequence: number,
  { read, entries, base, saved }: JournalOutlineRead,
  project: (read: JournalOutlineRows) => AgentSessionConversationOutlineEntry[]
): JournalOutlineCache | undefined {
  const { rows, sends } = read
  const turn = rows.findLast((row) => ![undefined, row.source.item.itemId].includes(openedBy(row)))
  const named = turn && openedBy(turn)!
  const sent = named && sentAs(sends).get(named)
  const opener = rows.findLast(({ source: { item } }) => [named, sent].includes(item.itemId))
  if (!opener) {
    return undefined
  }
  const sequence = opener.sequence - 1
  const firstLaterRow = rows.findIndex((row) => row.sequence > sequence)
  const finished = rows.slice(0, firstLaterRow)
  const unsaved = saved ? finished.filter((row) => row.sequence > saved.sequence) : finished
  if (unsaved.length < (saved ? MIN_ROWS_BETWEEN_SAVES : 1)) {
    return undefined
  }
  const asked = new Set(finished.filter(isAsked).map((row) => row.source.item.itemId))
  const isFinished = ({ submission }: JournalOutlineSend) =>
    asked.has(agentJournalSubmissionKey(submission.clientMessageId))
  // A rewind keeps a removed message's send, so sends are covered only up to the first such one.
  const uncovered = sends.find((send) => !isFinished(send))
  const lastSend = sends.at(-1)?.ordinal ?? base?.sendOrdinal ?? -1
  const sendOrdinal = uncovered ? uncovered.ordinal - 1 : lastSend
  const rowOrdinal = finished.reduce(
    (highest, { ordinal }) => Math.max(highest, ordinal),
    base?.rowOrdinal ?? -1
  )
  const later = {
    rows: rows.slice(firstLaterRow),
    sends: sends.filter((send) => send.ordinal > sendOrdinal)
  }
  const firstLater = entries.findIndex((entry) => entry.sequence > sequence)
  const split = firstLater === -1 ? entries.length : firstLater
  if (
    sends.some((send) => isFinished(send) && send.submission.dispatchState === 'pending') ||
    later.rows.some((row) => row.ordinal <= rowOrdinal) ||
    !recordsTurns(finished) ||
    !journalOutlineRowsStandAlone(later) ||
    JSON.stringify(project(later)) !== JSON.stringify(entries.slice(split))
  ) {
    return undefined
  }
  const json = JSON.stringify({
    cacheVersion: OUTLINE_CACHE_VERSION,
    rowOrdinal,
    sendOrdinal,
    entries: [...(base?.entries ?? []), ...entries.slice(0, split)]
  })
  return { sessionId, epoch, readSequence, sequence, rowOrdinal, json }
}

/** Runs in the sole writer: refuses when a change since the read touched what would be saved. */
export function saveJournalDomainOutlineCache(
  db: Database.Database,
  cache: JournalOutlineCache
): boolean {
  const prefix = [cache.sessionId, cache.epoch] as const
  const kept = db
    .prepare(
      'SELECT 1 FROM journal_chat_state WHERE session_id=? AND epoch=? AND retained_sequence<=?'
    )
    .get(...prefix, cache.readSequence)
  if (!kept) {
    return false
  }
  const changes = db
    .prepare(
      'SELECT changes_json FROM journal_events WHERE session_id=? AND epoch=? AND sequence>?'
    )
    .all(...prefix, cache.readSequence)
    .map((row): JournalDomainEventChanges => JSON.parse(String(row.changes_json)))
  const changed = changes.flatMap(({ items, submissions }) => [
    ...items.map((item) => item.itemId),
    ...submissions.map(agentJournalSubmissionKey)
  ])
  // A send answered late moves to a new place but keeps its row number, so both are compared.
  const touched =
    changes.some(({ removedItemIds }) => removedItemIds?.length) ||
    db
      .prepare(`SELECT 1 FROM json_each(?) changed CROSS JOIN journal_items item
      WHERE item.session_id=? AND item.epoch=? AND item.item_id=changed.value
        AND (item.sequence<=? OR item.ordinal<=? OR EXISTS(SELECT 1 FROM journal_items owner
          WHERE owner.session_id=item.session_id AND owner.epoch=item.epoch
          AND owner.item_id IN (item.turn_item_id,item.opener_item_id) AND owner.sequence<=?)) LIMIT 1`)
      .get(JSON.stringify(changed), ...prefix, cache.sequence, cache.rowOrdinal, cache.sequence)
  if (touched) {
    return false
  }
  return (
    Number(
      db
        .prepare(`INSERT INTO journal_outline_cache
    (session_id,epoch,source_sequence,source_revision,budget_bytes,outline_json)
    VALUES(?,?,?,${FINISHED_PART},0,?)
    ON CONFLICT(session_id,epoch) DO UPDATE SET source_sequence=excluded.source_sequence,
    source_revision=excluded.source_revision,budget_bytes=excluded.budget_bytes,outline_json=excluded.outline_json
    WHERE source_revision<>${FINISHED_PART} OR excluded.source_sequence>=source_sequence`)
        .run(...prefix, cache.sequence, cache.json).changes
    ) > 0
  )
}
