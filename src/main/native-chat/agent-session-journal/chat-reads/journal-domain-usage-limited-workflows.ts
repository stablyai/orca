import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import { claudeBackgroundTaskIdentity } from '../../../claude/background-tasks/claude-background-task-identity'
import type { JournalSqlScope } from './journal-sql-scope'

export type JournalUsageLimitedWorkflow = {
  label: string
  agents: number
  resume: string
}

// The description can contain example calls. Only take the one paired with the CLI's run ID.
const RESUME_CALL =
  /^Run ID: (wf_[\w-]+)\r?\n[^\r\n]*?(Workflow\(\{scriptPath: "[^"\r\n]+", resumeFromRunId: "\1"\}\))/m

function latestAnswer(scope: JournalSqlScope, floor: number) {
  const row = scope.db
    .prepare(`SELECT ordinal, payload_json FROM journal_items INDEXED BY journal_items_kind
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind='turn' AND root=1 AND queue_command_turn=0
      AND sequence>? AND json_extract(payload_json,'$.body.outcome')='success'
    ORDER BY ordinal DESC LIMIT 1`)
    .get(...scope.prefix, floor)
  if (!row) {
    return null
  }
  const { itemId, body } = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
  return body.kind === 'turn' ? { ordinal: Number(row.ordinal), itemId, turn: body } : null
}

function answeredWorkflow(
  answer: ReturnType<typeof latestAnswer>,
  launch: string | null,
  noticeOrdinal: number | null,
  settledAt: number
): boolean {
  if (!answer || answer.itemId === launch) {
    return false
  }
  if (noticeOrdinal === null) {
    // A terminal patch can outlive the process without the corresponding notice.
    return (answer.turn.startedAt ?? 0) > settledAt
  }
  if (answer.ordinal !== noticeOrdinal) {
    return answer.ordinal > noticeOrdinal
  }
  // A notice can queue behind an unrelated user turn, or be folded into its answer.
  return (
    answer.turn.userItemId === answer.itemId ||
    (launch !== null && answer.turn.answeredTurnItemIds?.includes(launch) === true)
  )
}

/** The task stays on its launch turn, whose success only acknowledges the launch. A separate
 *  notification turn can answer it, as can a later successful turn after the reset. */
function pendingWorkflows(scope: JournalSqlScope, floor: number) {
  const from = agentJournalItemKey(claudeBackgroundTaskIdentity(''))
  const rows = scope.db
    .prepare(`SELECT task.payload_json, task.turn_item_id, task.ordinal, notice.ordinal AS notice_ordinal
    FROM journal_items AS task INDEXED BY sqlite_autoindex_journal_items_1
    JOIN json_each(task.payload_json,'$.body.blocks') AS block
    LEFT JOIN journal_items AS notice ON notice.session_id=task.session_id AND notice.epoch=task.epoch
      AND notice.item_id=json_extract(block.value,'$.usageLimitTurnItemId') AND notice.hidden=0
    WHERE task.session_id=? AND task.epoch=? AND task.item_id>=? AND task.item_id<?
      AND task.hidden=0 AND task.sequence>? AND json_extract(block.value,'$.type')='background-task'
      AND json_extract(block.value,'$.kind')='workflow' AND json_extract(block.value,'$.usageLimitedAgents')>0
    ORDER BY task.ordinal`)
    .all(
      ...scope.prefix,
      from,
      from.slice(0, -1) + String.fromCharCode(from.charCodeAt(from.length - 1) + 1),
      floor
    )
  if (!rows.length) {
    return []
  }
  const answer = latestAnswer(scope, floor)
  return rows.flatMap((row) => {
    const { body } = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
    const run = body.kind === 'message' ? body.blocks.find(isBackgroundTaskBlock) : undefined
    const turn = typeof row.turn_item_id === 'string' ? row.turn_item_id : null
    const notice = row.notice_ordinal === null ? null : Number(row.notice_ordinal)
    if (
      !run?.usageLimitedAgents ||
      run.settledAt === undefined ||
      (run.state !== 'done' && run.state !== 'blocked') ||
      answeredWorkflow(answer, turn, notice, run.settledAt)
    ) {
      return []
    }
    return [{ run, agents: run.usageLimitedAgents, turn, ordinal: Number(row.ordinal) }]
  })
}

export function readJournalDomainUsageLimitedWorkflows(
  scope: JournalSqlScope,
  floor: number
): JournalUsageLimitedWorkflow[] {
  const pending = pendingWorkflows(scope, floor)
  if (!pending.length) {
    return []
  }
  // A resume keeps its run ID, so it answers only the rows before it.
  const lastResumes = new Map(
    scope.db
      .prepare(`SELECT json_extract(payload_json,'$.body.input.resumeFromRunId') AS run_id, MAX(ordinal) AS ordinal
    FROM journal_items INDEXED BY journal_items_kind
    WHERE session_id=? AND epoch=? AND hidden=0 AND kind='tool-call' AND ordinal>?
      AND json_extract(payload_json,'$.body.name')='Workflow'
      AND json_extract(payload_json,'$.body.state')='completed'
      AND json_extract(payload_json,'$.body.input.resumeFromRunId') IS NOT NULL
    GROUP BY run_id`)
      .all(...scope.prefix, pending[0].ordinal)
      .map((row) => [String(row.run_id), Number(row.ordinal)])
  )
  const readLaunch = scope.db.prepare(`SELECT payload_json FROM journal_items
    INDEXED BY journal_items_stop_turn WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=?
    AND kind='tool-call' AND json_extract(payload_json,'$.body.callId')=? LIMIT 1`)
  return pending.flatMap(({ run, agents, turn, ordinal }) => {
    const launch =
      turn && run.parentToolUseId
        ? readLaunch.get(...scope.prefix, turn, run.parentToolUseId)
        : undefined
    const call =
      launch && scope.decode<AgentJournalRenderItem>(scope.examined(launch).payload_json).body
    const resume =
      call?.kind === 'tool-call' && call.name === 'Workflow'
        ? RESUME_CALL.exec(call.output?.head ?? '')
        : null
    // Without its run ID, Claude could only start the paid work over.
    return resume && (lastResumes.get(resume[1]) ?? -1) < ordinal
      ? [{ label: run.label, agents, resume: resume[2] }]
      : []
  })
}
