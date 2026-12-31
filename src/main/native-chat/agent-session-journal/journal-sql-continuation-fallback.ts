import {
  needsDshResultPairing,
  reconcileDshTaskFailures
} from '#shared/agent-session/journal/agent-session-journal-dsh-results'
import {
  journalTaskCall,
  journalTaskList
} from '#shared/agent-session/journal/agent-session-journal-task-list'
import type Database from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { nativeChatTaskListTool } from '#shared/native-chat/input/task-lists/native-chat-task-list'
import { jsonBytes } from '../agent-session-wire/publication/history/json-string-shortening'
import type { JournalContinuationBoundary, JournalContinuedPayload } from './journal-reads'
import {
  readEarliestDeliveredPrompt,
  readLatestDeliveredPrompt
} from './history/journal-sql-history-existence'
import {
  clipDshSnapshots,
  CONTINUED_ROW_BYTES,
  EXPORT_BOUNDED_PAYLOAD,
  fitOversizedItemToBudget,
  ITEM_CLIPPED_SQL
} from './journal-sql-continuation-payload'
import { hydrateJournalItemOwner } from './items/journal-item-owner-column'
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
  bytes: number
  clipped: boolean
  role?: Role
  taskList: boolean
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
const HANDOFF_COLUMNS = `${POSITION}, kind, message_role, item_owner_json,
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

export function readHandoffContinuation(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  clear: number,
  boundary: JournalContinuationBoundary
): { items: AgentJournalRenderItem[]; continued: JournalContinuedPayload[]; truncated: boolean } {
  const prefix = [target.sessionId, target.epoch] as const
  const excluded = agentJournalSubmissionKey(boundary.excludeSubmission)
  const bounds = [...prefix, clear, boundary.beforeFence, excluded] as const
  const budget = boundary.maxReplyBytes ?? Number.MAX_SAFE_INTEGER
  const scanLimit = boundary.maxScanRows ?? 256
  const hydrated = new Map<string, Candidate | null>()

  const clipDsh = clipDshSnapshots(db, prefix)
  let needsPairing = false
  const hydrate = (row: SqliteRow): Candidate | null => {
    const id = String(row.item_id)
    const json = typeof row.payload_json === 'string' ? row.payload_json : null
    const parsed: AgentJournalRenderItem | null =
      json === null ? readLargeHandoffMessage(db, prefix, id, budget) : JSON.parse(json)
    if (!parsed) {
      hydrated.set(id, null)
      return null
    }
    const jsonSize = json === null ? 0 : Buffer.byteLength(json)
    const clipped = clipDsh(parsed, row.clipped === 1) || excerptLargeHandoffProse(parsed, jsonSize)
    needsPairing ||= needsDshResultPairing(parsed)
    const stored = json !== null && hasJournalStoredOutput(parsed)
    const { item, taken } = stored
      ? resolveStoredContinuationItem(db, prefix, json, parsed, row)
      : resolveInlineContinuationItem(db, prefix, parsed, row)
    const bytes =
      json !== null && !clipped && !stored && item === parsed && !taken ? jsonSize : jsonBytes(item)
    // Identify snapshots before fitting the input to the handoff budget. Grok merges by id.
    const call = item.body.kind === 'tool-call' && item.body.state !== 'failed' ? item.body : null
    const candidate: Candidate = {
      item,
      taken,
      bytes: bytes + 1,
      clipped: clipped || row.clipped === 1,
      role:
        row.priority_role === 'user' || row.priority_role === 'assistant'
          ? row.priority_role
          : undefined,
      taskList:
        row.task_list_frame === 1 ||
        (call !== null && nativeChatTaskListTool(journalTaskCall(item.itemId, call).name) !== null),
      ordinal: Number(row.ordinal)
    }
    hydrated.set(id, candidate)
    return candidate
  }

  const tail: Candidate[] = []
  const latest = new Map<Role, Candidate | null>()
  let remaining = budget - 1
  let scanned = 0
  let oldestScanned: SqliteRow | undefined
  let truncated = scanLimit <= 0
  let droppedTaskListAt: number | null = null
  if (!truncated) {
    const rows = db
      .prepare(`SELECT ${HANDOFF_COLUMNS} FROM journal_items AS items
      INDEXED BY journal_items_visible_position WHERE hidden=0 AND ${FENCED_ROWS}
      ${NEWEST_FIRST} LIMIT ?`)
      .iterate(budget, ...bounds, scanLimit)
    for (const row of rows) {
      scanned++
      oldestScanned = row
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
      const candidate = hydrate(row)
      if (
        candidate &&
        candidate.bytes > remaining &&
        tail.length === 0 &&
        candidate.item.body.kind !== 'message' &&
        fitOversizedItemToBudget(candidate.item, remaining - 1)
      ) {
        candidate.bytes = jsonBytes(candidate.item) + 1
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

  if (needsPairing && reconcileTailTasks(tail) > remaining) {
    truncated = true
  }

  let byId: ReturnType<Database.Database['prepare']> | undefined
  const hydrateById = (id: unknown): Candidate | null => {
    if (typeof id !== 'string') {
      return null
    }
    if (hydrated.has(id)) {
      return hydrated.get(id) ?? null
    }
    byId ??= db.prepare(`SELECT ${HANDOFF_COLUMNS} FROM journal_items AS items
      WHERE session_id=? AND epoch=? AND item_id=?`)
    const row = byId.get(budget, ...prefix, id)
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
    const end = Number(oldestScanned?.sequence ?? Number.MAX_SAFE_INTEGER)
    for (const { item_id: id, stored_bytes: storedBytes } of db
      .prepare(EARLIER_MESSAGES)
      .iterate(...prefix, ...bounds, end, ...bounds, end)) {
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

  const recoverExchange = (selected: Map<string, Candidate>, spare: number): void => {
    if (!oldestScanned || spare <= 0) {
      return
    }
    const edge = {
      item: {
        sequence: Number(oldestScanned.sequence),
        sequenceIndex: Number(oldestScanned.sequence_index)
      },
      ordinal: Number(oldestScanned.ordinal)
    }
    // The scan can end on the confirmation itself or on the proposal just before it.
    const oldest = tail.at(-1)
    const reply =
      oldest?.role === 'assistant' && oldest.item.itemId === oldestScanned.item_id
        ? tail.at(-2)
        : undefined
    let anchor: Candidate | undefined
    for (const row of selected.values()) {
      if (
        row.role === 'user' &&
        (comparePosition(row, edge) <= 0 || row.item.itemId === reply?.item.itemId) &&
        (!anchor || comparePosition(row, anchor) > 0)
      ) {
        anchor = row
      }
    }
    if (!anchor) {
      return
    }
    // Seek the immediate predecessor before checking eligibility. Never scan past a mismatch.
    const inline = 'octet_length(payload_json)+coalesce(octet_length(item_owner_json),0)+1<=?'
    const previous = db.prepare(`SELECT ${POSITION}, revision, kind, ${ASSISTANT_PROSE} AS prose,
      owner_fence, CASE WHEN ${inline} THEN payload_json END AS payload_json,
      CASE WHEN ${inline} THEN item_owner_json END AS item_owner_json
      FROM journal_items INDEXED BY journal_items_root_position
      WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
        AND (sequence,sequence_index,ordinal)<(?,?,?) ${NEWEST_FIRST} LIMIT 1`)
    let room = Math.min(spare, OLDER_MESSAGE_BYTES)
    const prior = (next: Candidate, prose: boolean): Candidate | undefined => {
      const { sequence, sequenceIndex = 0 } = next.item
      const row = previous.get(room, room, ...prefix, sequence, sequenceIndex, next.ordinal)
      if (
        !row ||
        Number(row.sequence) <= clear ||
        Number(row.owner_fence) >= boundary.beforeFence ||
        row.item_id === excluded ||
        (prose ? row.prose !== 1 : row.kind !== 'tool-call')
      ) {
        return
      }
      const kept = selected.get(String(row.item_id))
      if (kept) {
        return kept.item.revision === row.revision ? kept : undefined
      }
      if (typeof row.payload_json !== 'string') {
        return
      }
      const parsed: AgentJournalRenderItem = JSON.parse(row.payload_json)
      const item = hydrateJournalItemOwner(parsed, row.item_owner_json)
      if (item.revision !== row.revision || item.itemId !== row.item_id) {
        return
      }
      const bytes = jsonBytes(item) + 1
      room -= bytes
      if (room >= 0) {
        const ordinal = Number(row.ordinal)
        return { item, bytes, ordinal, clipped: false, taken: null, taskList: false }
      }
      return undefined
    }
    const proposal = prior(anchor, true)
    if (proposal?.item.body.kind === 'message' && !proposal.taken) {
      const tool = prior(proposal, false)
      const call = tool?.item.body
      if (
        tool &&
        call?.kind === 'tool-call' &&
        call.state === 'completed' &&
        call.output &&
        !call.output.truncated &&
        !tool.taken &&
        !hasJournalStoredOutput(tool.item) &&
        !nativeChatTaskListTool(journalTaskCall(tool.item.itemId, call).name)
      ) {
        selected.set(proposal.item.itemId, proposal)
        selected.set(tool.item.itemId, tool)
      }
    }
  }

  const select = (): Candidate[] => {
    const pinned = [newest('user'), newest('assistant'), earliest()] as const
    const { selected, spare } = selectHandoffTail(
      tail,
      ...pinned,
      boundary.fillEarlierMessages ? earlierThan([...tail, ...pinned]) : [],
      budget,
      droppedTaskListAt
    )
    if (boundary.fillEarlierMessages) {
      recoverExchange(selected, spare)
    }
    return [...selected.values()].sort(comparePosition)
  }
  const selected = truncated ? select() : tail.toReversed()
  return {
    items: selected.map(({ item }) => item),
    continued: selected.flatMap(({ item, taken }, index) =>
      taken ? [{ index, itemId: item.itemId, revision: item.revision, ...taken }] : []
    ),
    truncated
  }
}

// Pair older imports before fitting the tail can separate an error from its call.
function reconcileTailTasks(tail: Candidate[]): number {
  let delta = 0
  const items = tail.toReversed().map(({ item }) => item)
  reconcileDshTaskFailures(items)
  for (const [index, item] of items.entries()) {
    const candidate = tail[tail.length - 1 - index]!
    if (candidate.item === item) {
      continue
    }
    const bytes = jsonBytes(item) + 1
    delta += bytes - candidate.bytes
    candidate.item = item
    candidate.bytes = bytes
    if (item.body.kind === 'tool-call' && item.body.state === 'failed') {
      candidate.taskList = false
    }
  }
  return delta
}

/** The candidate within `allowance`, its message trimmed when it is larger. */
function fitCandidate(candidate: Candidate, allowance: number): Candidate | null {
  if (candidate.bytes <= allowance) {
    return candidate
  }
  const item = fitHandoffMessage(candidate.item, allowance - 1)
  return item && { ...candidate, item, bytes: jsonBytes(item) + 1 }
}

/** The candidate within `allowance` when its text can be shortened that far; the original is kept. */
function shortenToolCandidate(candidate: Candidate, allowance: number): Candidate {
  const item = { ...candidate.item }
  return candidate.bytes > allowance && fitOversizedItemToBudget(item, allowance - 1)
    ? { ...candidate, item, bytes: jsonBytes(item) + 1, clipped: true }
    : candidate
}

function comparePosition(
  a: Candidate,
  b: { item: { sequence: number; sequenceIndex?: number }; ordinal: number }
): number {
  return (
    a.item.sequence - b.item.sequence ||
    (a.item.sequenceIndex ?? 0) - (b.item.sequenceIndex ?? 0) ||
    a.ordinal - b.ordinal
  )
}

function selectHandoffTail(
  tail: Candidate[],
  user: Candidate | null,
  assistant: Candidate | null,
  earliest: Candidate | null,
  earlier: Candidate[],
  budget: number,
  droppedTaskListAt: number | null
): { selected: Map<string, Candidate>; spare: number } {
  const selected = new Map<string, Candidate>()
  let remaining = budget - 1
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
    if (taskListDropped && row.taskList) {
      continue
    }
    const before = selected.size
    reserved -= reservedFor.get(row) ?? 0
    const { kind } = row.item.body
    const shown = shownTools > 0 && (kind === 'tool-call' || kind === 'diff')
    if (row.role || row.taskList) {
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
      row.taskList &&
      (dropped ||
        (row.clipped &&
          row.item.body.kind === 'tool-call' &&
          (row.item.body.input === null ||
            journalTaskList(row.item.itemId, row.item.body) === null)))
    ) {
      taskListDropped = true
    }
  }
  for (const message of earlier) {
    add(message, remaining)
  }
  return { selected, spare: remaining }
}
