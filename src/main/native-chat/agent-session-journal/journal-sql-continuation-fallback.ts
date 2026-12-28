import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  nativeChatTaskListTool,
  normalizeNativeChatTaskList
} from '../../../shared/native-chat/input/task-lists/native-chat-task-list'
import { jsonBytes } from '../agent-session-wire/publication/history/json-string-shortening'
import type {
  JournalContinuationBoundary,
  JournalContinuationContext,
  JournalContinuedPayload
} from './journal-reads'
import {
  readEarliestDeliveredPrompt,
  readLatestDeliveredPrompt
} from './history/journal-sql-history-existence'
import {
  CONTINUED_ROW_BYTES,
  continuedDescriptorBytes,
  EXPORT_BOUNDED_PAYLOAD,
  fitOversizedItemToBudget,
  ITEM_CLIPPED_SQL,
  maxContinuedIndexDigits
} from './journal-sql-continuation-payload'
import {
  continuationSubmissionColumnSql,
  continuationSubmissionParams,
  parsePackedContinuationSubmission,
  sortContinuationSubmissions,
  type ContinuationSubmissionRow
} from './continuation/journal-sql-continuation-submissions'
import { hasJournalStoredOutput } from './output/journal-stored-output'
import {
  EXPORT_STORED_BLOB,
  resolveInlineContinuationItem,
  resolveStoredContinuationItem
} from './output/journal-stored-output-continuation'
import {
  excerptLargeHandoffProse,
  fitHandoffMessage,
  readLargeHandoffMessage
} from './continuation/journal-sql-continuation-message'

type Role = 'user' | 'assistant'
type Candidate = {
  item: AgentJournalRenderItem
  taken: Pick<JournalContinuedPayload, 'field' | 'bytes'> | null
  submission: ContinuationSubmissionRow | null
  overheadBytes: number
  bytes: number
  clipped: boolean
  role?: Role
  taskListFrame?: true
  ordinal: number
}

// Roughly what the hand-over text has room for: of one older message, and of all of them.
const OLDER_MESSAGE_BYTES = 16 * 1024
const EARLIER_MESSAGES_BYTES = 48 * 1024
// Of each kind, so many short replies cannot push out the prompts between them.
const EARLIER_MESSAGE_ROWS = 64
// Stored bytes: an inline image is read whole and only then trimmed away. Fits a few screenshots.
const EARLIER_MESSAGES_READ_BYTES = 4 * 1024 * 1024
// The hand-over text shows up to 2,000 characters of an output, and 8,000 of all tool calls.
const SHOWN_TOOL_ROWS = 4
const NEWEST_FIRST = 'ORDER BY sequence DESC, sequence_index DESC, ordinal DESC'
const FENCED_ROWS = 'session_id=? AND epoch=? AND sequence>? AND owner_fence<? AND item_id<>?'
const ASSISTANT_PROSE =
  "root=1 AND message_role='assistant' AND command_entry=0 AND assistant_prose=1"
const TASK_LIST_STATUS_FRAME = `(root=1 AND kind='status' AND (
  (json_extract(payload_json,'$.body.providerFrame.provider')='codex'
    AND json_extract(payload_json,'$.body.providerFrame.kind')='notification:turn/plan/updated')
  OR (json_extract(payload_json,'$.body.providerFrame.provider')='antigravity'
    AND json_extract(payload_json,'$.body.providerFrame.kind') IN ('plan','plan_update','plan_removed'))
))`
const POSITION = 'item_id, sequence, sequence_index, ordinal'
/** Both kinds of message at or before a sequence, each from its own index. */
const EARLIER_MESSAGES = `SELECT item_id, (SELECT octet_length(payload_json) FROM journal_items
    WHERE session_id=? AND epoch=? AND item_id=earlier.item_id) AS stored_bytes FROM (
  SELECT * FROM (SELECT ${POSITION} FROM journal_delivered_prompts
    INDEXED BY journal_delivered_prompt_position
    WHERE ${FENCED_ROWS} AND sequence<=? ${NEWEST_FIRST} LIMIT ${EARLIER_MESSAGE_ROWS})
  UNION ALL
  SELECT * FROM (SELECT ${POSITION} FROM journal_items INDEXED BY journal_items_status_prose
    WHERE hidden=0 AND ${ASSISTANT_PROSE} AND ${FENCED_ROWS} AND sequence<=?
    ${NEWEST_FIRST} LIMIT ${EARLIER_MESSAGE_ROWS})
) AS earlier ${NEWEST_FIRST}`
const HANDOFF_COLUMNS = `item_id, sequence, ordinal, kind, message_role, item_owner_json,
  CASE WHEN prompt=1 AND EXISTS (
    SELECT 1 FROM journal_delivered_prompts AS prompt
    WHERE prompt.session_id=items.session_id AND prompt.epoch=items.epoch AND prompt.item_id=items.item_id
  ) THEN 'user'
    WHEN ${ASSISTANT_PROSE} THEN 'assistant' END AS priority_role,
  CASE WHEN ${TASK_LIST_STATUS_FRAME} THEN 1 ELSE 0 END AS task_list_frame,
  CASE WHEN kind='status' THEN CASE WHEN ${TASK_LIST_STATUS_FRAME}
    AND octet_length(payload_json)<=${CONTINUED_ROW_BYTES}
    AND json_extract(payload_json,'$.body.providerFrame.payload.truncated') IS NOT 1
    THEN payload_json END
    WHEN message_role='reasoning' THEN NULL
    WHEN kind='message' THEN CASE WHEN octet_length(payload_json)<=? THEN payload_json END
    ELSE ${EXPORT_BOUNDED_PAYLOAD} END AS payload_json,
  CASE WHEN kind NOT IN ('status','message') THEN ${ITEM_CLIPPED_SQL} ELSE 0 END AS clipped,
  CASE WHEN kind IN ('tool-call','diff') THEN ${EXPORT_STORED_BLOB} END AS output_blob`

function hydrateHandoffCandidate(
  db: Database.Database,
  prefix: readonly [string, string],
  row: SqliteRow,
  budget: number,
  maxIndexDigits: number,
  hydrated: Map<string, Candidate | null>,
  maxTailBytes?: number
): Candidate | null {
  const id = String(row.item_id)
  const json = typeof row.payload_json === 'string' ? row.payload_json : null
  const submission = parsePackedContinuationSubmission(row.submission_packed)
  const parsed: AgentJournalRenderItem | null =
    json === null
      ? readLargeHandoffMessage(
          db,
          prefix,
          id,
          Math.max(0, budget - 1 - (submission ? submission.bytes + 1 : 0))
        )
      : JSON.parse(json)
  if (!parsed) {
    hydrated.set(id, null)
    return null
  }
  const jsonSize = json === null ? 0 : Buffer.byteLength(json)
  const clipped = excerptLargeHandoffProse(parsed, jsonSize)
  const stored = json !== null && hasJournalStoredOutput(parsed)
  const { item, taken } = stored
    ? resolveStoredContinuationItem(db, prefix, json, parsed, row)
    : resolveInlineContinuationItem(db, prefix, parsed, row)
  const itemBytes =
    json !== null && !clipped && !stored && item === parsed && !taken ? jsonSize : jsonBytes(item)
  const continuedBytes = taken
    ? continuedDescriptorBytes(item.itemId, item.revision, taken, maxIndexDigits) + 1
    : 0
  if (maxTailBytes !== undefined && itemBytes + 1 + continuedBytes > maxTailBytes) {
    return null
  }
  const overheadBytes = 1 + continuedBytes + (submission ? submission.bytes + 1 : 0)
  const candidate: Candidate = {
    item,
    taken,
    submission,
    overheadBytes,
    bytes: itemBytes + overheadBytes,
    clipped: clipped || row.clipped === 1,
    role:
      row.priority_role === 'user' || row.priority_role === 'assistant'
        ? row.priority_role
        : undefined,
    ...(row.task_list_frame === 1 ? { taskListFrame: true as const } : {}),
    ordinal: Number(row.ordinal)
  }
  hydrated.set(id, candidate)
  return candidate
}

export function readHandoffContinuation(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number,
  boundary: JournalContinuationBoundary,
  envelopeBytes = 0
): {
  items: AgentJournalRenderItem[]
  submissions: JournalContinuationContext['submissions']
  continued: JournalContinuedPayload[]
  truncated: boolean
} {
  const prefix = [target.sessionId, target.epoch] as const
  const bounds = [
    ...prefix,
    clear,
    boundary.beforeFence,
    agentJournalSubmissionKey(boundary.excludeSubmission)
  ] as const
  const hasBudget = boundary.maxReplyBytes !== undefined
  const budget = hasBudget
    ? Math.max(0, boundary.maxReplyBytes! - envelopeBytes)
    : Number.MAX_SAFE_INTEGER
  const maxIndexDigits = hasBudget ? maxContinuedIndexDigits(boundary.maxReplyBytes!) : 1
  const subColumn = `${continuationSubmissionColumnSql(clear)} AS submission_packed`
  const subParams = continuationSubmissionParams(clear, boundary)
  const scanLimit = boundary.maxScanRows ?? 256
  const hydrated = new Map<string, Candidate | null>()
  const hydrate = (row: SqliteRow, maxTailBytes?: number): Candidate | null =>
    hydrateHandoffCandidate(db, prefix, row, budget, maxIndexDigits, hydrated, maxTailBytes)

  const tail: Candidate[] = []
  const latest = new Map<Role, Candidate | null>()
  let remaining = budget
  let scanned = 0
  let oldestScanned = Number.MAX_SAFE_INTEGER
  let truncated = scanLimit <= 0
  let droppedTaskListAt: number | null = null
  if (!truncated) {
    const rows = db
      .prepare(`SELECT ${HANDOFF_COLUMNS}, ${subColumn} FROM journal_items AS items
      INDEXED BY journal_items_visible_position WHERE hidden=0 AND ${FENCED_ROWS}
      ${NEWEST_FIRST} LIMIT ?`)
      .iterate(budget, ...subParams, ...bounds, scanLimit)
    for (const row of rows) {
      scanned++
      oldestScanned = Number(row.sequence)
      if (
        (row.kind === 'status' && row.task_list_frame !== 1) ||
        row.message_role === 'reasoning'
      ) {
        continue
      }
      const role = row.priority_role
      if (row.payload_json === null) {
        truncated = true
        if (row.task_list_frame === 1) {
          droppedTaskListAt ??= tail.length
          continue
        }
        // Seek the newest large row for each role after collecting the bounded tail.
        if (role === 'user' || role === 'assistant') {
          if (!latest.has(role)) {
            latest.set(role, null)
          }
          continue
        }
        if (tail.length > 0) {
          continue
        }
      }
      const candidate = hydrate(row, tail.length > 0 ? remaining : undefined)
      if (
        candidate &&
        candidate.bytes > remaining &&
        tail.length === 0 &&
        candidate.item.body.kind !== 'message' &&
        fitOversizedItemToBudget(candidate.item, remaining - candidate.overheadBytes)
      ) {
        candidate.bytes = jsonBytes(candidate.item) + candidate.overheadBytes
        candidate.clipped = true
      }
      if (!candidate || candidate.bytes > remaining) {
        truncated = true
        break
      }
      remaining -= candidate.bytes
      tail.push(candidate)
      if (candidate.role && !latest.has(candidate.role)) {
        latest.set(candidate.role, candidate)
      }
      truncated ||= candidate.clipped
    }
    truncated ||= scanned >= scanLimit
  }

  let byId: ReturnType<Database.Database['prepare']> | undefined
  const hydrateById = (id: unknown): Candidate | null => {
    if (typeof id !== 'string') {
      return null
    }
    if (hydrated.has(id)) {
      return hydrated.get(id) ?? null
    }
    byId ??= db.prepare(`SELECT ${HANDOFF_COLUMNS}, ${subColumn} FROM journal_items AS items
      WHERE session_id=? AND epoch=? AND item_id=?`)
    const row = byId.get(budget, ...subParams, ...prefix, id)
    return row ? hydrate(row) : null
  }

  const newest = (role: Role): Candidate | null => {
    const inTail = latest.get(role)
    if (inTail) {
      return inTail
    }
    const id =
      role === 'user'
        ? readLatestDeliveredPrompt(db, bounds)
        : db
            .prepare(`SELECT item_id FROM journal_items INDEXED BY journal_items_status_prose
        WHERE hidden=0 AND ${ASSISTANT_PROSE} AND ${FENCED_ROWS} ${NEWEST_FIRST} LIMIT 1`)
            .get(...bounds)?.item_id
    return hydrateById(id)
  }

  const earliest = (): Candidate | null => hydrateById(readEarliestDeliveredPrompt(db, bounds))

  const earlierThan = (kept: readonly (Candidate | null)[]): Candidate[] => {
    const known = new Set(kept.map((candidate) => candidate?.item.itemId))
    const earlier: Candidate[] = []
    let room = EARLIER_MESSAGES_BYTES
    let readRoom = EARLIER_MESSAGES_READ_BYTES
    for (const { item_id: id, stored_bytes: storedBytes } of db
      .prepare(EARLIER_MESSAGES)
      .iterate(...prefix, ...bounds, oldestScanned, ...bounds, oldestScanned)) {
      if (known.has(String(id)) || Number(storedBytes) > readRoom) {
        continue
      }
      readRoom -= Number(storedBytes)
      const candidate = hydrateById(id)
      const fitted = candidate && fitCandidate(candidate, OLDER_MESSAGE_BYTES)
      if (!fitted) {
        continue
      }
      room -= fitted.bytes
      if (room < 0) {
        break
      }
      earlier.push(fitted)
    }
    return earlier
  }

  const select = (): Candidate[] => {
    const pinned = [newest('user'), newest('assistant'), earliest()] as const
    return selectHandoffTail(
      tail,
      ...pinned,
      boundary.fillEarlierMessages ? earlierThan([...tail, ...pinned]) : [],
      budget,
      droppedTaskListAt
    )
  }
  const selected = truncated ? select() : tail.toReversed()
  return {
    items: selected.map(({ item }) => item),
    submissions: sortContinuationSubmissions(
      selected.flatMap(({ submission }) => (submission ? [submission] : []))
    ),
    continued: selected.flatMap(({ item, taken }, index) =>
      taken ? [{ index, itemId: item.itemId, revision: item.revision, ...taken }] : []
    ),
    truncated
  }
}

function isTaskListCandidate(candidate: Candidate): boolean {
  const { body } = candidate.item
  return (
    candidate.taskListFrame === true ||
    (body.kind === 'tool-call' &&
      body.state !== 'failed' &&
      nativeChatTaskListTool(body.name) !== null)
  )
}

/** The candidate within `allowance`, its message trimmed when it is larger. */
function fitCandidate(candidate: Candidate, allowance: number): Candidate | null {
  if (candidate.bytes <= allowance) {
    return candidate
  }
  const itemAllowance = allowance - candidate.overheadBytes
  if (itemAllowance <= 0) {
    return null
  }
  const item = fitHandoffMessage(candidate.item, itemAllowance)
  return item && { ...candidate, item, bytes: jsonBytes(item) + candidate.overheadBytes }
}

/** The candidate within `allowance` when its text can be shortened that far; the original is kept. */
function shortenToolCandidate(candidate: Candidate, allowance: number): Candidate {
  const itemAllowance = allowance - candidate.overheadBytes
  const item = { ...candidate.item }
  return candidate.bytes > allowance &&
    itemAllowance > 0 &&
    fitOversizedItemToBudget(item, itemAllowance)
    ? { ...candidate, item, bytes: jsonBytes(item) + candidate.overheadBytes, clipped: true }
    : candidate
}

function selectHandoffTail(
  tail: Candidate[],
  user: Candidate | null,
  assistant: Candidate | null,
  earliest: Candidate | null,
  earlier: Candidate[],
  budget: number,
  droppedTaskListAt: number | null
): Candidate[] {
  const selected = new Map<string, Candidate>()
  let remaining = budget
  const add = (candidate: Candidate | null, allowance: number, trim = false): void => {
    if (!candidate || selected.has(candidate.item.itemId)) {
      return
    }
    const fitted = trim || candidate.bytes <= allowance ? fitCandidate(candidate, allowance) : null
    if (fitted) {
      selected.set(fitted.item.itemId, fitted)
      remaining -= fitted.bytes
    }
  }
  const firstPrompt = earliest && earliest.item.itemId !== user?.item.itemId ? earliest : null
  if (firstPrompt) {
    add(
      firstPrompt,
      Math.min(firstPrompt.bytes, OLDER_MESSAGE_BYTES, Math.floor(remaining / 3)),
      true
    )
  }
  // Each role gets room if both are large, and may use what the other role doesn't need.
  const userAllowance = assistant
    ? Math.max(remaining - assistant.bytes, Math.floor(remaining / 2))
    : remaining
  add(user, userAllowance, true)
  add(assistant, remaining, true)
  // Older tool rows give way to messages; the few the hand-over text shows are shortened.
  const reservedFor = new Map<Candidate, number>()
  let reserved = 0
  if (earlier.length > 0) {
    const reserve = Math.min(EARLIER_MESSAGES_BYTES, Math.floor(remaining / 2))
    const waiting = tail.filter(({ role, item }) => role && !selected.has(item.itemId))
    for (const message of [...waiting, ...earlier]) {
      const share = Math.min(message.bytes, OLDER_MESSAGE_BYTES, reserve - reserved)
      reservedFor.set(message, share)
      reserved += share
    }
  }
  let shownTools = earlier.length > 0 ? SHOWN_TOOL_ROWS : 0
  let taskListDropped = false
  for (let index = 0; index < tail.length; index++) {
    if (droppedTaskListAt !== null && index >= droppedTaskListAt) {
      taskListDropped = true
    }
    const row = tail[index]!
    if (taskListDropped && isTaskListCandidate(row)) {
      continue
    }
    const before = selected.size
    reserved -= reservedFor.get(row) ?? 0
    const { kind } = row.item.body
    const shown = shownTools > 0 && (kind === 'tool-call' || kind === 'diff')
    if (row.role || isTaskListCandidate(row)) {
      add(row, remaining)
    } else if (shown) {
      const room = Math.max(remaining - reserved, Math.floor(remaining / 2))
      add(shortenToolCandidate(row, Math.floor(room / shownTools)), room)
    } else {
      add(row, index === 0 ? remaining : remaining - reserved)
    }
    shownTools -= Number(shown)
    const dropped = selected.size === before && !selected.has(row.item.itemId)
    if (
      isTaskListCandidate(row) &&
      (dropped ||
        (row.clipped &&
          row.item.body.kind === 'tool-call' &&
          normalizeNativeChatTaskList(row.item.body.name, row.item.body.input) === null))
    ) {
      taskListDropped = true
    }
  }
  for (const message of earlier) {
    add(message, remaining)
  }
  return [...selected.values()].sort(
    (a, b) =>
      a.item.sequence - b.item.sequence ||
      (a.item.sequenceIndex ?? 0) - (b.item.sequenceIndex ?? 0) ||
      a.ordinal - b.ordinal
  )
}
