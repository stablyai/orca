import type Database from '../../sqlite/sync-database'
import type { SqliteBindings, SqliteRow } from '../../sqlite/sqlite-statement'
import type {
  AgentJournalDispatchState,
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnJoin
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalContinuationBoundary, JournalContinuationContext } from './journal-reads'

const PAGE = 256
const MAX_PROJECTED_REASON_CHARS = 128
const MAX_PROJECTED_KIND_CHARS = 128
const MAX_PROJECTED_SOURCE_CHARS = 64

export type SelectedContinuationSubmission = {
  itemId: string
  submittedAt: number
  ordinal: number
  messageId: string
  payload: AgentJournalSubmission
  bytes: number
}

/** Fetch bounded delivery metadata only for selected transcript items so large reasons or old submissions cannot blow the reply budget. */
export function readSelectedItemSubmissions(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number,
  boundary: JournalContinuationBoundary,
  items: readonly AgentJournalRenderItem[]
): SelectedContinuationSubmission[] {
  if (items.length === 0) {
    return []
  }
  const prefix = [target.sessionId, target.epoch] as const
  const stmt = db.prepare(`SELECT
      s.item_id, s.submitted_at, s.ordinal, s.message_id,
      s.dispatch_state, s.dispatch_fence, s.fingerprint, s.accepted_sequence,
      json_extract(s.payload_json, '$.providerItemId') AS provider_item_id,
      CASE WHEN json_type(s.payload_json, '$.reason')='text'
        THEN substr(json_extract(s.payload_json, '$.reason'), 1, ${MAX_PROJECTED_REASON_CHARS})
        ELSE NULL END AS reason,
      json_type(s.payload_json, '$.rejection') AS rejection_type,
      CASE WHEN json_type(s.payload_json, '$.rejection.kind')='text'
        THEN substr(json_extract(s.payload_json, '$.rejection.kind'), 1, ${MAX_PROJECTED_KIND_CHARS})
        ELSE NULL END AS rejection_kind,
      json_extract(s.payload_json, '$.rejection.neverReachedAgent') AS rejection_never_reached,
      json_extract(s.payload_json, '$.resolvedAt') AS resolved_at,
      json_extract(s.payload_json, '$.submittedSequence') AS submitted_sequence,
      json_type(s.payload_json, '$.answeredInTurn') AS answered_in_turn_type,
      json_extract(s.payload_json, '$.answeredInTurn.turnItemId') AS answered_turn_item_id,
      json_extract(s.payload_json, '$.answeredInTurn.via') AS answered_turn_via,
      json_extract(s.payload_json, '$.recovered') AS recovered,
      json_extract(s.payload_json, '$.handoverRecorded') AS handover_recorded,
      json_extract(s.payload_json, '$.handedOverAt') AS handed_over_at,
      json_extract(s.payload_json, '$.queuedMessageId') AS queued_message_id,
      json_extract(s.payload_json, '$.origin') AS origin,
      CASE WHEN json_type(s.payload_json, '$.source.kind')='text'
        THEN substr(json_extract(s.payload_json, '$.source.kind'), 1, ${MAX_PROJECTED_SOURCE_CHARS})
        ELSE NULL END AS source_kind,
      json_extract(s.payload_json, '$.keptAsQueuedMessageId') AS kept_as_queued_message_id
    FROM json_each(?) AS wanted
    CROSS JOIN journal_submission_attempts s INDEXED BY journal_submission_item
    WHERE s.session_id=? AND s.epoch=? AND s.current=1 AND s.item_id=wanted.value
      ${clear > 0 ? 'AND s.accepted_sequence>?' : ''}
      AND s.message_id<>?`)
  const rows: SelectedContinuationSubmission[] = []
  const itemIds = [...new Set(items.map((item) => item.itemId))]
  for (let offset = 0; offset < itemIds.length; offset += PAGE) {
    const batch = itemIds.slice(offset, offset + PAGE)
    const matched = stmt.all(
      JSON.stringify(batch),
      ...prefix,
      ...(clear > 0 ? [clear] : []),
      boundary.excludeSubmission
    )
    for (const row of matched) {
      const payload = projectBoundedSubmission(row)
      rows.push({
        itemId: String(row.item_id),
        submittedAt: Number(row.submitted_at),
        ordinal: Number(row.ordinal),
        messageId: String(row.message_id),
        payload,
        // Include 1 byte for the JSON array comma separator.
        bytes: Buffer.byteLength(JSON.stringify(payload), 'utf8') + 1
      })
    }
  }
  rows.sort(
    (left, right) =>
      left.submittedAt - right.submittedAt ||
      left.ordinal - right.ordinal ||
      (left.messageId < right.messageId ? -1 : left.messageId > right.messageId ? 1 : 0)
  )
  return rows
}

function projectBoundedSubmission(row: SqliteRow): AgentJournalSubmission {
  const rejection =
    row.rejection_type === 'object'
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bounded delivery projection preserves only failure classification fields.
        ({
          ...(typeof row.rejection_kind === 'string' ? { kind: row.rejection_kind } : {}),
          ...(row.rejection_never_reached === 1 ? { neverReachedAgent: true } : {})
        } as AgentJournalSubmission['rejection'])
      : undefined
  const via: AgentJournalTurnJoin | null =
    row.answered_turn_via === 'start' || row.answered_turn_via === 'steer'
      ? row.answered_turn_via
      : null
  const answeredInTurn =
    row.answered_in_turn_type === 'null'
      ? null
      : row.answered_in_turn_type === 'object' &&
          typeof row.answered_turn_item_id === 'string' &&
          via !== null
        ? { turnItemId: row.answered_turn_item_id, via }
        : undefined
  return {
    clientMessageId: String(row.message_id),
    fence: Number(row.dispatch_fence),
    payloadFingerprint: String(row.fingerprint),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite dispatch_state column stores AgentJournalDispatchState values.
    dispatchState: String(row.dispatch_state) as AgentJournalDispatchState,
    providerItemId: typeof row.provider_item_id === 'string' ? row.provider_item_id : null,
    reason: typeof row.reason === 'string' ? row.reason : null,
    ...(rejection !== undefined ? { rejection } : {}),
    submittedAt: Number(row.submitted_at),
    resolvedAt: typeof row.resolved_at === 'number' ? row.resolved_at : null,
    ...(typeof row.submitted_sequence === 'number'
      ? { submittedSequence: row.submitted_sequence }
      : {}),
    ...(answeredInTurn !== undefined ? { answeredInTurn } : {}),
    ...(row.recovered === 1 ? { recovered: true as const } : {}),
    ...(row.handover_recorded === 1 ? { handoverRecorded: true as const } : {}),
    ...(typeof row.handed_over_at === 'number' ? { handedOverAt: row.handed_over_at } : {}),
    ...(typeof row.accepted_sequence === 'number'
      ? { acceptedSequence: row.accepted_sequence }
      : {}),
    ...(typeof row.queued_message_id === 'string'
      ? { queuedMessageId: row.queued_message_id }
      : {}),
    ...(row.origin === 'client' || row.origin === 'host' ? { origin: row.origin } : {}),
    ...(typeof row.source_kind === 'string' ? { source: { kind: row.source_kind } } : {}),
    ...(typeof row.kept_as_queued_message_id === 'string'
      ? { keptAsQueuedMessageId: row.kept_as_queued_message_id }
      : {})
  }
}

export function applySelectedSubmissionBudget(
  selected: readonly SelectedContinuationSubmission[],
  items: AgentJournalRenderItem[],
  itemSizes: number[],
  continued: { index: number }[],
  budget: { remainingBytes: number }
): { submissions: JournalContinuationContext['submissions']; truncated: boolean } {
  const droppedItemIds = new Set<string>()
  const subBytesByItem = new Map<string, number>()
  let submissionBytes = 0
  for (const entry of selected) {
    submissionBytes += entry.bytes
    subBytesByItem.set(entry.itemId, (subBytesByItem.get(entry.itemId) ?? 0) + entry.bytes)
  }
  budget.remainingBytes -= submissionBytes
  let truncated = false
  while (items.length > 1 && budget.remainingBytes < 0) {
    const droppedIndex = items.length - 1
    const dropped = items.pop()!
    budget.remainingBytes += itemSizes.pop()!
    const reclaimedSub = subBytesByItem.get(dropped.itemId)
    if (reclaimedSub !== undefined) {
      budget.remainingBytes += reclaimedSub
      subBytesByItem.delete(dropped.itemId)
    }
    droppedItemIds.add(dropped.itemId)
    while (continued.length > 0 && continued.at(-1)!.index === droppedIndex) {
      continued.pop()
    }
    truncated = true
  }
  const submissions =
    droppedItemIds.size > 0
      ? selected.filter((entry) => !droppedItemIds.has(entry.itemId)).map((entry) => entry.payload)
      : selected.map((entry) => entry.payload)
  return { submissions, truncated }
}

export function readAllContinuationSubmissions(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number
): JournalContinuationContext['submissions'] {
  const prefix = [target.sessionId, target.epoch] as const
  const submissions: JournalContinuationContext['submissions'][number][] = []
  for (let after: SqliteBindings = []; ;) {
    const rows = db
      .prepare(`SELECT payload_json, submitted_at, ordinal, message_id
      FROM journal_submission_attempts INDEXED BY journal_submission_order
      WHERE session_id=? AND epoch=? AND current=1
        ${clear > 0 ? 'AND accepted_sequence>?' : ''}
        ${after.length ? 'AND (submitted_at, ordinal, message_id)>(?, ?, ?)' : ''}
      ORDER BY submitted_at ASC, ordinal ASC, message_id ASC LIMIT ?`)
      .all(...prefix, ...(clear > 0 ? [clear] : []), ...after, PAGE)
    for (const row of rows) {
      submissions.push(JSON.parse(String(row.payload_json)))
    }
    const next = nextPage(rows, ['submitted_at', 'ordinal', 'message_id'])
    if (next.length === 0) {
      return submissions
    }
    after = next
  }
}

function nextPage(rows: readonly SqliteRow[], columns: readonly string[]): SqliteBindings {
  const last = rows.at(-1)
  return last && rows.length === PAGE ? columns.map((column) => last[column]) : []
}
