import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  normalizeNativeChatTaskList,
  type NativeChatTaskList
} from '../../../shared/native-chat/input/task-lists/native-chat-task-list'
import {
  ACP_TASK_LIST_PLAN_PROVIDERS,
  readAcpPlanFrame
} from '../../../shared/native-chat/input/task-lists/native-chat-task-list-frames'
import type { JournalSqlScope } from './journal-sql-scope'

// A turn rarely runs more tools than this after it last wrote its plan; past it the plan reads as none.
const NEWEST_TOOL_CALLS = 300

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
  minSequence: number
): Map<string, RowPos> {
  // Filter in SQL so unrelated or malformed status rows cannot evict or fail plan-removal reads.
  const statusRows = scope.db
    .prepare(`SELECT payload_json,sequence,sequence_index,ordinal FROM journal_items
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND sequence>=?
      AND json_valid(payload_json)
      AND json_extract(payload_json,'$.body.providerFrame.provider') IN (${ACP_TASK_LIST_PLAN_PROVIDERS.map(() => '?').join(',')})
      AND json_extract(payload_json,'$.body.providerFrame.kind') IN ('plan','plan_update','plan_removed')
    ORDER BY sequence DESC,sequence_index DESC,ordinal DESC`)
    .all(...scope.prefix, minSequence, ...ACP_TASK_LIST_PLAN_PROVIDERS)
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
 *  from that turn's newest active task-list call, never an earlier turn's. Read it when that newest
 *  call is the running turn's; a turn that has run no tool yet still answers with the turn before it. */
export function readJournalDomainLatestTaskList(scope: JournalSqlScope): NativeChatTaskList | null {
  const rows = scope.db
    .prepare(`SELECT payload_json,turn_item_id,sequence,sequence_index,ordinal FROM journal_items
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='tool-call'
    ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT ?`)
    .all(...scope.prefix, NEWEST_TOOL_CALLS)
  const turn = rows[0]?.turn_item_id
  let removedByPlan: Map<string, RowPos> | null = null
  let sawRemovedPlan = false
  for (const row of rows) {
    if (row.turn_item_id !== turn) {
      break
    }
    const { body } = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
    const list =
      body.kind === 'tool-call' && body.state !== 'failed'
        ? normalizeNativeChatTaskList(body.name, body.input)
        : null
    if (
      !list ||
      (body.kind === 'tool-call' && body.state === 'running' && list.tasks.length === 0)
    ) {
      continue
    }
    if (list.planId) {
      // Only query status rows when a named ACP plan snapshot is present, bounded to this turn.
      removedByPlan ??= loadRemovedPlanPositions(
        scope,
        Number(
          rows.findLast((candidate) => candidate.turn_item_id === turn)?.sequence ?? row.sequence
        )
      )
      const clearedAt = removedByPlan.get(list.planId)
      if (clearedAt && isAfter(clearedAt, posOf(row))) {
        sawRemovedPlan = true
        continue
      }
    }
    return list
  }
  return sawRemovedPlan ? { tasks: [] } : null
}
