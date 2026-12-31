import type {
  AgentSessionConversationOutline,
  AgentSessionConversationOutlineEntry
} from '#shared/agent-session/view/messages/agent-session-conversation-outline'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type Database from '../../../sqlite/sync-database'
import type { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import type { JournalDomainEventChanges } from '../database/journal-domain-schema'
import type { JournalOutlineSource } from './journal-domain-outline-source'

// Version 5 holds finished questions apart from the rest; earlier versions held one whole outline.
const OUTLINE_CACHE_VERSION = 5
/** Never a real revision, so an older build cannot take a finished part for a whole outline. */
const FINISHED_PART = -1
const MIN_ROWS_BETWEEN_SAVES = 64

type JournalOutlineSend = { ordinal: number; submission: AgentJournalSubmission }
export type JournalOutlineRows = { rows: JournalOutlineSource[]; sends: JournalOutlineSend[] }
type Entries = AgentSessionConversationOutlineEntry[]

/**
 * The questions placed at or before `sequence`. They are finished when no row or send after them
 * shares a name with them: a message, a turn, or an ID the provider gave. Later rows then cannot
 * change them, and the triggers forget them when one of their own rows or sends changes.
 */
export type SavedJournalOutline = {
  sequence: number
  sendOrdinal: number
  /** Sends up to `sendOrdinal` that no finished question owns, such as one a rewind removed. */
  openSends: number[]
  names: string[]
  entries: Entries
  /** What follows them while the chat stays at exactly this position. */
  rest?: JournalOutlineHead & { entries: Entries; trimmed?: TrimmedOutline }
}
type JournalOutlineHead = { head: number; revision: number; budgetBytes: number }
/** The whole list as cut down to `budgetBytes`, kept only when it did not fit. */
type TrimmedOutline = Pick<AgentSessionConversationOutline, 'entries' | 'omittedEntries'>

export const NOTHING_FINISHED: SavedJournalOutline = {
  sequence: -1,
  sendOrdinal: -1,
  openSends: [],
  names: [],
  entries: []
}

export type JournalOutlineCache = {
  sessionId: string
  epoch: string
  readSequence: number
  sequence: number
  json: string
}

export function readSavedJournalOutline(scope: JournalSqlScope): SavedJournalOutline | undefined {
  const row = scope.db
    .prepare(`SELECT outline_json FROM journal_outline_cache
    WHERE session_id=? AND epoch=? AND source_revision=${FINISHED_PART}`)
    .get(...scope.prefix)
  if (!row) {
    return undefined
  }
  try {
    const { cacheVersion, ...saved } = scope.decode<
      SavedJournalOutline & { cacheVersion?: number }
    >(row.outline_json)
    return cacheVersion === OUTLINE_CACHE_VERSION ? saved : undefined
  } catch {
    // A damaged row is rebuilt from the chat itself.
    return undefined
  }
}

const isAsked = ({ item: { body } }: JournalOutlineSource) =>
  body.kind === 'message' && body.role === 'user'

/** The message a turn says it answers, unless the turn started on its own. */
const openedBy = ({ item: { body, itemId } }: JournalOutlineSource) =>
  body.kind === 'turn' && body.userItemId !== itemId ? body.userItemId : undefined

function namesIn({ rows, sends }: JournalOutlineRows): Set<string> {
  const names = [
    ...rows.flatMap((row) => [
      isAsked(row) || row.item.body.kind === 'turn' ? row.item.itemId : undefined,
      row.item.turnScope?.kind === 'turn' ? row.item.turnScope.turnItemId : undefined,
      openedBy(row)
    ]),
    ...sends.flatMap(({ submission }) => [
      agentJournalSubmissionKey(submission.clientMessageId),
      submission.providerItemId,
      submission.answeredInTurn?.turnItemId
    ])
  ]
  return new Set(names.filter((name) => typeof name === 'string'))
}

/** Older chats leave out who belongs to which turn, and readers then go by place or time. A part
 *  of such a chat can change without any name showing it, so it is always read in full. */
const everyTieIsNamed = ({ rows, sends }: JournalOutlineRows): boolean =>
  rows.every(
    ({ item: { body, turnScope } }) =>
      turnScope !== undefined && (body.kind !== 'turn' || body.userItemId !== undefined)
  ) &&
  sends.every(
    ({ submission: { dispatchState, answeredInTurn } }) =>
      dispatchState !== 'rejected' || answeredInTurn !== undefined
  )

/** Whether questions holding these names stay finished with these rows and sends after them. */
export function journalOutlineStaysFinished(
  finished: readonly string[],
  later: JournalOutlineRows
): boolean {
  const names = namesIn(later)
  return everyTieIsNamed(later) && !finished.some((name) => names.has(name))
}

type ProjectRows = (read: JournalOutlineRows) => Entries

/** Finishes everything before the message that opened the newest turn, if that part stands alone. */
function finishMore(
  { rows, sends }: JournalOutlineRows,
  entries: Entries,
  base: SavedJournalOutline,
  minRows: number,
  project: ProjectRows
): { part: SavedJournalOutline; rest: Entries } | undefined {
  const named = rows.flatMap((row) => openedBy(row) ?? []).at(-1)
  const send = sends.find(({ submission }) => submission.providerItemId === named)?.submission
  const sent = send && agentJournalSubmissionKey(send.clientMessageId)
  const cut = rows.findLastIndex((row) => isAsked(row) && [named, sent].includes(row.item.itemId))
  if (cut < minRows) {
    return undefined
  }
  const sequence = rows[cut].item.sequence - 1
  const finished = rows.slice(0, cut)
  const asked = new Set(finished.filter(isAsked).map((row) => row.item.itemId))
  const isFinished = ({ submission }: JournalOutlineSend) =>
    asked.has(agentJournalSubmissionKey(submission.clientMessageId))
  const finishedSends = sends.filter(isFinished)
  const later = { rows: rows.slice(cut), sends: sends.filter((each) => !isFinished(each)) }
  const names = [...new Set([...base.names, ...namesIn({ rows: finished, sends: finishedSends })])]
  const firstLater = entries.findIndex((entry) => entry.sequence > sequence)
  const split = firstLater === -1 ? entries.length : firstLater
  const rest = entries.slice(split)
  if (
    finished.at(-1)!.item.sequence > sequence ||
    finishedSends.some(({ submission }) => submission.dispatchState === 'pending') ||
    !everyTieIsNamed({ rows: finished, sends: finishedSends }) ||
    !journalOutlineStaysFinished(names, later) ||
    JSON.stringify(project(later)) !== JSON.stringify(rest)
  ) {
    return undefined
  }
  const sendOrdinal = Math.max(base.sendOrdinal, finishedSends.at(-1)?.ordinal ?? -1)
  const openSends = later.sends.flatMap(({ ordinal }) => (ordinal < sendOrdinal ? [ordinal] : []))
  const finishedEntries = [...base.entries, ...entries.slice(0, split)]
  return { part: { sequence, sendOrdinal, openSends, names, entries: finishedEntries }, rest }
}

/** What to save after a read: a finished part that grew, and the rest too while nothing is running. */
export function planJournalOutlineCache(
  { sessionId, epoch }: JournalSqlScope,
  at: JournalOutlineHead,
  read: JournalOutlineRows,
  entries: Entries,
  base: SavedJournalOutline | undefined,
  bounded: TrimmedOutline,
  project: ProjectRows
): JournalOutlineCache | undefined {
  const settled =
    !read.rows.some(({ item: { body } }) => body.kind === 'turn' && body.state === 'running') &&
    !read.sends.some(({ submission }) => submission.dispatchState === 'pending')
  const minRows = base && !settled ? MIN_ROWS_BETWEEN_SAVES : 1
  const more = finishMore(read, entries, base ?? NOTHING_FINISHED, minRows, project)
  if (!more && !settled) {
    return undefined
  }
  const { part, rest } = more ?? { part: base ?? NOTHING_FINISHED, rest: entries }
  const whole = [...part.entries, ...rest]
  const fits =
    bounded.omittedEntries === 0 && bounded.entries.every((entry, index) => entry === whole[index])
  const trimmed = fits
    ? undefined
    : { entries: bounded.entries, omittedEntries: bounded.omittedEntries }
  const json = JSON.stringify({
    ...part,
    rest: settled ? { ...at, entries: rest, trimmed } : undefined,
    cacheVersion: OUTLINE_CACHE_VERSION
  })
  return { sessionId, epoch, readSequence: at.head, sequence: part.sequence, json }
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
  // By name too: a message that moved after the read is no longer placed in the finished part.
  const touched =
    changes.some(({ removedItemIds }) => removedItemIds?.length) ||
    db
      .prepare(`SELECT 1 FROM json_each(?) changed LEFT JOIN journal_items item
        ON item.session_id=? AND item.epoch=? AND item.item_id=changed.value
      WHERE item.sequence<=?
        OR changed.value IN (SELECT value FROM json_each(?,'$.names')) LIMIT 1`)
      .get(JSON.stringify(changed), ...prefix, cache.sequence, cache.json)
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
    WHERE source_revision<>${FINISHED_PART} OR excluded.source_sequence>=source_sequence OR ?`)
        .run(...prefix, cache.sequence, cache.json, Number(changes.length === 0)).changes
    ) > 0
  )
}
