import { askedModelLabel } from '#shared/agent-session/options/model-catalog/model-id-label'
import type Database from '../../../sqlite/sync-database'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { latestStructuredAgentSessionPrompt } from '#shared/agent-session/requests/structured-agent-session-latest-request'
import { antigravityUserDisplayText } from '#shared/agent-session/view/messages/antigravity-orca-context-prefix'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { journalDomainContextHead } from '../continuation/journal-sql-continuation-context'
import { isStructuredAgentSessionCommandTurn } from '#shared/agent-session/requests/structured-agent-session-command-entry'
import {
  journalVisibleItem,
  newestJournalDomainTurnOrClear
} from '../history/journal-sql-item-reads'
import { JournalSqlScope } from '../chat-reads/journal-sql-scope'
import { isJournalSqlSkippedWakeTurn, journalSqlReportCheck } from '../status/journal-sql-wake-turn'
import type {
  JournalExecutionOutputProbe,
  JournalOutgrownChild,
  JournalOutgrownChildRead,
  JournalRestartProgress
} from './journal-lifecycle-reads'
import { readJournalStoredItem } from '../items/journal-stored-output-rows'

export type JournalSqlLifecycleRead =
  | { kind: 'latest-prompt' }
  | { kind: 'restart-progress'; cursor: AgentJournalCursor }
  | { kind: 'outgrown-child'; input: JournalOutgrownChildRead }
  | { kind: 'execution-output-matches'; probe: JournalExecutionOutputProbe }

export type JournalSqlLifecycleReadResult =
  | { kind: 'latest-prompt'; prompt: string }
  | { kind: 'restart-progress'; progress: JournalRestartProgress }
  | { kind: 'outgrown-child'; child: JournalOutgrownChild }
  | { kind: 'execution-output-matches'; matchedIndices: readonly number[] }

/** Once per reattached child, which then keeps its own marks: this reads every status row and rejected send. */
function readSavedRefusals(
  db: Database.Database,
  prefix: readonly [string, string],
  { fence, launchFence = fence, readSavedRefusals: wanted }: JournalOutgrownChildRead
) {
  return wanted && launchFence < fence
    ? db
        .prepare(`SELECT model FROM (
      SELECT json_extract(payload_json,'$.body.failure.cliTooOld.model') AS model
      FROM journal_items INDEXED BY journal_items_kind
      WHERE session_id=? AND epoch=? AND hidden=0 AND kind='status' AND root=1
        AND COALESCE(execution_owner,owner_fence) BETWEEN ? AND ?
      UNION SELECT json_extract(payload_json,'$.rejection.cliTooOld.model')
      FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND current=1
        AND dispatch_state='rejected' AND dispatch_fence BETWEEN ? AND ?) WHERE model IS NOT NULL`)
        .all(...prefix, launchFence, fence, ...prefix, launchFence, fence)
    : []
}

/** Runs synchronously in the caller's existing reader snapshot. */
export function readJournalDomainLifecycle(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  operation: JournalSqlLifecycleRead
): JournalSqlLifecycleReadResult {
  const prefix = [target.sessionId, target.epoch] as const
  if (operation.kind === 'latest-prompt') {
    const stmt = db.prepare(`SELECT payload_json FROM journal_items
      WHERE session_id=? AND epoch=? AND hidden=0 AND prompt=1
      ORDER BY sequence DESC,sequence_index DESC,ordinal DESC`)
    for (const row of stmt.iterate(...prefix)) {
      const item = readJournalStoredItem(db, prefix, row.payload_json)
      if (antigravityUserDisplayText(item) !== null) {
        return { kind: 'latest-prompt', prompt: latestStructuredAgentSessionPrompt([item]) }
      }
    }
    return { kind: 'latest-prompt', prompt: '' }
  }
  if (operation.kind === 'restart-progress') {
    return {
      kind: 'restart-progress',
      progress: {
        epoch: journalDomainContextHead(db, target).epoch,
        acceptedInputs: db
          .prepare(`SELECT payload_json FROM journal_submission_attempts
        WHERE session_id=? AND epoch=? AND current=1 AND accepted_sequence>?
        ORDER BY accepted_sequence,ordinal`)
          .all(...prefix, operation.cursor.sequence)
          .map((row) => JSON.parse(String(row.payload_json)))
      }
    }
  }
  if (operation.kind === 'execution-output-matches') {
    const { afterSequence: floor, scopedTurns, unscopedSpans } = operation.probe
    const kinds = "('tool-call','diff','approval','question')"
    const matched = new Set<number>()
    if (scopedTurns.length) {
      const stmt = db.prepare(`SELECT 1 FROM journal_items INDEXED BY journal_items_stop_turn
        WHERE session_id=? AND epoch=? AND hidden=0 AND turn_item_id=? AND turn_item_id IS NOT NULL
          AND sequence>? AND kind IN ${kinds} LIMIT 1`)
      for (const t of scopedTurns) {
        if (!matched.has(t.index) && stmt.get(...prefix, t.turnItemId, floor)) {
          matched.add(t.index)
        }
      }
    }
    if (unscopedSpans.some((s) => !matched.has(s.index))) {
      const head =
        'SELECT 1 FROM journal_items INDEXED BY journal_items_root_position WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND (sequence,sequence_index)>=(?,?)'
      const tail = `AND turn_item_id IS NULL AND kind IN ${kinds} LIMIT 1`
      const bounded = db.prepare(`${head} AND (sequence,sequence_index)<(?,?) ${tail}`)
      const unbounded = db.prepare(`${head} ${tail}`)
      for (const s of unscopedSpans) {
        if (matched.has(s.index)) {
          continue
        }
        const loSeq = Math.max(s.startSequence, floor + 1)
        const loIdx = s.startSequence > floor ? s.startSequenceIndex : -2_147_483_648
        const endIdx = s.endSequenceIndex ?? 0
        if (
          s.endSequence !== undefined
            ? (loSeq < s.endSequence || (loSeq === s.endSequence && loIdx < endIdx)) &&
              bounded.get(...prefix, loSeq, loIdx, s.endSequence, endIdx)
            : unbounded.get(...prefix, loSeq, loIdx)
        ) {
          matched.add(s.index)
        }
      }
    }
    return { kind: 'execution-output-matches', matchedIndices: [...matched] }
  }
  const { fence, launchFence = fence, nextClientMessageId } = operation.input
  const signedOut = Boolean(
    db
      .prepare(`SELECT 1 FROM journal_submission_attempts
      WHERE session_id=? AND epoch=? AND current=1 AND signed_out=1
        AND dispatch_fence BETWEEN ? AND ? LIMIT 1`)
      .get(...prefix, launchFence, fence) ||
    db
      .prepare(`SELECT 1 FROM journal_items
      WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND signed_out=1
        AND COALESCE(execution_owner,owner_fence) BETWEEN ? AND ? LIMIT 1`)
      .get(...prefix, launchFence, fence)
  )
  const newestTurnItem = newestJournalDomainTurnOrClear(db, prefix)
  const newestTurn = readAgentJournalTurn(newestTurnItem?.body)
  const skipReports = journalSqlReportCheck(new JournalSqlScope(db, ...prefix))
  const skipForLimit = (item: AgentJournalRenderItem) =>
    isJournalSqlSkippedWakeTurn({ db, prefix }, item, skipReports) ||
    isStructuredAgentSessionCommandTurn(
      readAgentJournalTurn(item.body),
      (id) => journalVisibleItem(db, prefix, id)?.body
    )
  const limitedTurnItem =
    newestTurnItem && skipForLimit(newestTurnItem)
      ? newestJournalDomainTurnOrClear(db, prefix, skipForLimit)
      : newestTurnItem
  // A live process that hit a usage limit keeps its in-memory login; replacing it on the next
  // send lets it pick up a fresh external login (e.g. `agy` in a terminal).
  const failure =
    limitedTurnItem &&
    readAgentJournalTurnOutcome(readAgentJournalTurn(limitedTurnItem.body)) === 'failure' &&
    db
      .prepare(`SELECT json_extract(payload_json,'$.body.failure.usageLimit.resetsAt') AS resets_at,
          json_extract(payload_json,'$.body.failure.cliTooOld.model') AS model,
          (SELECT json_extract(payload_json,'$.options.model') FROM journal_submission_attempts WHERE session_id=?
            AND epoch=? AND dispatch_state='accepted' ORDER BY accepted_sequence DESC LIMIT 1) AS asked
        FROM journal_items INDEXED BY journal_items_stop_turn
        WHERE session_id=? AND epoch=? AND hidden=0 AND root=1 AND kind='status' AND turn_item_id=?
          AND COALESCE(execution_owner,owner_fence) BETWEEN ? AND ?
          AND (json_extract(payload_json,'$.body.failure.kind')='usageLimitReached'
            OR json_extract(payload_json,'$.body.failure.cliTooOld.model') IS NOT NULL)
        LIMIT 1`)
      .get(...prefix, ...prefix, limitedTurnItem.itemId, launchFence, fence)
  const refusedModels =
    failure && typeof failure.model === 'string'
      ? [failure.model, askedModelLabel('claude', failure.asked?.toString())]
      : []
  const saved = readSavedRefusals(db, prefix, operation.input)
  const next =
    nextClientMessageId === undefined
      ? undefined
      : db
          .prepare(`SELECT payload_json
    FROM journal_items WHERE session_id=? AND epoch=? AND item_id=? AND hidden=0`)
          .get(...prefix, agentJournalSubmissionKey(nextClientMessageId))
  const nextItem: AgentJournalRenderItem | null = next
    ? readJournalStoredItem(db, prefix, next.payload_json)
    : null
  const body = nextItem?.body
  return {
    kind: 'outgrown-child',
    child: {
      signedOut,
      ...(failure &&
        failure.model === null &&
        limitedTurnItem && {
          limitedTurn: {
            turnItemId: limitedTurnItem.itemId,
            ...(typeof failure.resets_at === 'number' && { resetsAt: failure.resets_at })
          }
        }),
      refusedModels: [...refusedModels, ...saved.map((row) => String(row.model))],
      newestTurnCompletedAt: newestTurn?.completedAt,
      nextMessage: body?.kind === 'message' ? body : null
    }
  }
}
