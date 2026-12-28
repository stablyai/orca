import {
  journalTaskCall,
  journalTaskList
} from '#shared/agent-session/journal/agent-session-journal-task-list'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  nativeChatTaskListTool,
  type NativeChatTaskList
} from '../../../shared/native-chat/input/task-lists/native-chat-task-list'
import {
  ACP_TASK_LIST_PLAN_PROVIDERS,
  readAcpPlanFrame
} from '../../../shared/native-chat/input/task-lists/native-chat-task-list-frames'
import type { JournalSqlScope } from './chat-reads/journal-sql-scope'

// A turn rarely runs more tools than this after it last wrote its plan; past it the plan reads as none.
const NEWEST_TOOL_CALLS = 300
// Match the partial journal_items_status_tool index so SQLite can skip unrelated status rows.
const recentTools = `FROM journal_items INDEXED BY journal_items_status_tool
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1
      AND kind IN ('tool-call','diff') AND kind='tool-call'
    ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT ?`

// A clear can be the first update after reopen. Only the newest tool's turn is safe to read.
export function latestJournalToolTurn(
  db: JournalSqlScope['db'],
  sessionId: string,
  epoch: string
): string | null {
  const row = db.prepare(`SELECT turn_item_id ${recentTools}`).get(sessionId, epoch, 1)
  return typeof row?.turn_item_id === 'string' ? row.turn_item_id : null
}

type RowPos = readonly [number, number, number]
const posOf = (row: Record<string, unknown>): RowPos => [
  Number(row.sequence),
  Number(row.sequence_index),
  Number(row.ordinal)
]
const isAfter = (a: RowPos, b: RowPos): boolean =>
  a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2]

function loadRemovedPlanPositions(
  scope: JournalSqlScope,
  turn: string | null
): Map<string, RowPos> {
  const floor = scope.db
    .prepare(
      `SELECT min(sequence) AS first FROM (SELECT turn_item_id,sequence ${recentTools}) WHERE turn_item_id IS ?`
    )
    .get(...scope.prefix, NEWEST_TOOL_CALLS, turn)
  // Filter in SQL so unrelated or malformed status rows cannot evict or fail plan-removal reads.
  const statusRows = scope.db
    .prepare(`SELECT payload_json,sequence,sequence_index,ordinal FROM journal_items
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND sequence>=?
      AND json_valid(payload_json)
      AND json_extract(payload_json,'$.body.providerFrame.provider') IN (${ACP_TASK_LIST_PLAN_PROVIDERS.map(() => '?').join(',')})
      AND json_extract(payload_json,'$.body.providerFrame.kind') IN ('plan','plan_update','plan_removed')
    ORDER BY sequence DESC,sequence_index DESC,ordinal DESC`)
    .iterate(...scope.prefix, Number(floor?.first), ...ACP_TASK_LIST_PLAN_PROVIDERS)
  const newestClear = new Map<string, RowPos>()
  for (const row of statusRows) {
    const { body } = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
    const frame = body.kind === 'status' ? readAcpPlanFrame(body.providerFrame) : null
    if (frame?.kind === 'removed' && !newestClear.has(frame.planId)) {
      newestClear.set(frame.planId, posOf(row))
    }
  }
  return newestClear
}

/** The plan last written in the turn that ran the chat's newest tool call (its todo list), or null:
 *  failed or removed calls with no earlier valid plan clear the steps. Read it when that newest
 *  call is the running turn's; a turn that has run no tool yet still answers with the turn before it. */
export function readJournalDomainLatestTaskList(scope: JournalSqlScope): NativeChatTaskList | null {
  // Stop at the newest usable plan without materializing earlier tools' output.
  const rows = scope.db
    .prepare(`SELECT payload_json,turn_item_id,sequence,sequence_index,ordinal ${recentTools}`)
    .iterate(...scope.prefix, NEWEST_TOOL_CALLS)
  let turn: string | null | undefined
  let removedByPlan: Map<string, RowPos> | null = null
  let sawRemovedPlan = false
  let sawFailedPlan = false
  let count = 0
  for (const row of rows) {
    if (turn === undefined) {
      turn = typeof row.turn_item_id === 'string' ? row.turn_item_id : null
    }
    if (row.turn_item_id !== turn) {
      break
    }
    count++
    const { body, itemId } = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
    if (body.kind !== 'tool-call') {
      continue
    }
    if (body.state === 'failed') {
      sawFailedPlan ||= nativeChatTaskListTool(journalTaskCall(itemId, body).name) !== null
      continue
    }
    const list = journalTaskList(itemId, body)
    if (!list || (body.state === 'running' && list.tasks.length === 0)) {
      continue
    }
    if (list.planId) {
      // Only query status rows when a named ACP plan snapshot is present, bounded to this turn.
      removedByPlan ??= loadRemovedPlanPositions(scope, turn)
      const clearedAt = removedByPlan.get(list.planId)
      if (clearedAt && isAfter(clearedAt, posOf(row))) {
        sawRemovedPlan = true
        continue
      }
    }
    return list
  }
  return sawRemovedPlan || (sawFailedPlan && count < NEWEST_TOOL_CALLS) ? { tasks: [] } : null
}
