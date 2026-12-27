import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { isBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import { claudeBackgroundTaskIdentity } from '../../../claude/background-tasks/claude-background-task-identity'
import type { JournalSqlScope } from './journal-sql-scope'

export type JournalUsageLimitedWorkflow = {
  label: string
  /** How many of its agents the limit stopped. */
  agents: number
  /** What the call that launched it answered, which says how to resume the run. */
  launched: string | null
}

/** The turn that a run's own notice opens starts a moment before the run's row settles. */
const NOTICE_TURN_LEAD_MS = 1000

/** Claude workflow runs a usage limit cut short with nobody acting on it since: no one stopped the
 *  run, no turn started after it ended has succeeded, and no later run of the same workflow took its
 *  place. `floor`: the last clear, after which Claude can't resume an earlier run. */
export function readJournalDomainUsageLimitedWorkflows(
  scope: JournalSqlScope,
  floor: number
): JournalUsageLimitedWorkflow[] {
  const from = agentJournalItemKey(claudeBackgroundTaskIdentity(''))
  const runs = scope.db
    .prepare(`SELECT payload_json, turn_item_id FROM journal_items INDEXED BY sqlite_autoindex_journal_items_1
    WHERE session_id=? AND epoch=? AND item_id>=? AND item_id<? AND hidden=0 AND sequence>?
      AND EXISTS(SELECT 1 FROM json_each(payload_json,'$.body.blocks') block
        WHERE json_extract(block.value,'$.type')='background-task'
          AND json_extract(block.value,'$.kind')='workflow')
    ORDER BY ordinal`)
    .all(
      ...scope.prefix,
      from,
      from.slice(0, -1) + String.fromCharCode(from.charCodeAt(from.length - 1) + 1),
      floor
    )
    .flatMap((row) => {
      const { body } = scope.decode<AgentJournalRenderItem>(scope.examined(row).payload_json)
      const run = body.kind === 'message' ? body.blocks.find(isBackgroundTaskBlock) : undefined
      return run ? [{ run, turnItemId: row.turn_item_id }] : []
    })
  if (!runs.some(({ run }) => run.usageLimitedAgents)) {
    return []
  }
  const answeredFrom = Number(
    scope.db
      .prepare(`SELECT json_extract(payload_json,'$.body.startedAt') AS started_at FROM journal_items
      INDEXED BY journal_items_kind WHERE session_id=? AND epoch=? AND hidden=0 AND kind='turn'
      AND root=1 AND queue_command_turn=0 AND json_extract(payload_json,'$.body.outcome')='success'
      ORDER BY ordinal DESC LIMIT 1`)
      .get(...scope.prefix)?.started_at ?? 0
  )
  const readLaunch = scope.db.prepare(`SELECT payload_json FROM journal_items
    INDEXED BY journal_items_stop_turn WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=?
    AND kind='tool-call' AND json_extract(payload_json,'$.body.callId')=? LIMIT 1`)
  return runs.flatMap(({ run, turnItemId }) => {
    const { label, usageLimitedAgents: agents, settledAt } = run
    if (
      !agents ||
      run.state === 'idle' ||
      settledAt === undefined ||
      settledAt - NOTICE_TURN_LEAD_MS <= answeredFrom ||
      runs.some((later) => later.run.label === label && (later.run.startedAt ?? 0) >= settledAt)
    ) {
      return []
    }
    const launch =
      turnItemId !== null && run.parentToolUseId !== undefined
        ? readLaunch.get(...scope.prefix, turnItemId, run.parentToolUseId)
        : undefined
    const call =
      launch && scope.decode<AgentJournalRenderItem>(scope.examined(launch).payload_json).body
    return [{ label, agents, launched: (call?.kind === 'tool-call' && call.output?.head) || null }]
  })
}
