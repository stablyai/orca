import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  normalizeNativeChatTaskList,
  type NativeChatTaskList
} from '../../../shared/native-chat/input/task-lists/native-chat-task-list'
import { readAntigravityPlanFrame } from '../../../shared/native-chat/input/task-lists/native-chat-task-list-frames'
import type { JournalSqlScope } from './journal-sql-scope'

// A turn rarely runs more tools than this after it last wrote its plan; past it the plan reads as none.
const NEWEST_TOOL_CALLS = 300
const NEWEST_PLAN_CLEARS = 128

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
  // Filter to Antigravity plan frames in SQL so unrelated status rows cannot evict removals from the window.
  const statusRows = scope.db
    .prepare(`SELECT payload_json,sequence,sequence_index,ordinal FROM journal_items
    WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND sequence>=?
      AND json_extract(payload_json,'$.body.providerFrame.provider')='antigravity'
      AND json_extract(payload_json,'$.body.providerFrame.kind') IN ('plan','plan_update','plan_removed')
    ORDER BY sequence DESC,sequence_index DESC,ordinal DESC LIMIT ?`)
    .all(...scope.prefix, minSequence, NEWEST_PLAN_CLEARS)
  const newestClear = new Map<string, RowPos>()
  for (const row of statusRows) {
    const { body } = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
    const frame = body.kind === 'status' ? readAntigravityPlanFrame(body.providerFrame) : null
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
      return sawRemovedPlan ? { tasks: [] } : null
    }
    const { body } = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
    const list =
      body.kind === 'tool-call' && body.state !== 'failed'
        ? normalizeNativeChatTaskList(body.name, body.input)
        : null
    if (!list) {
      continue
    }
    if (list.planId) {
      // Only pay for status-row inspection when a named ACP plan snapshot is actually present, bounded to this turn.
      if (!removedByPlan) {
        let minTurnSequence = Number(row.sequence)
        for (const candidate of rows) {
          if (candidate.turn_item_id !== turn) {
            break
          }
          minTurnSequence = Number(candidate.sequence)
        }
        removedByPlan = loadRemovedPlanPositions(scope, minTurnSequence)
      }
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
