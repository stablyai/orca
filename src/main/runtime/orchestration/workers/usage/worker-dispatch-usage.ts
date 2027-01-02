// Worker token usage per Dispatch, kept on its dispatch_contexts row for prompt cache hit rates (#50919).
// Electron-free: only the orchestration reader thread runs these reads.

import type { OrchestrationDbConnection } from '../../db/orchestration-db'
import type { AutomationRunUsage } from '#shared/automations/history/automation-run'
import { readWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import { WORKER_DISPATCH_WORKTREE_EXPR } from '../../db/worker-dispatch/worker-created-worktrees'
import { exposeUtcTimestamp, toSqliteUtcTimestamp } from '../../db/utc-timestamp'
import {
  BEFORE_BRIEF_STAGES,
  SETTLE_DELAY_MS,
  type WorkerDispatchAwaitingUsage,
  type WorkerDispatchUsage
} from './worker-dispatch-usage-summary'
import { reopenedSessionSql } from './reopened-worker-session'

type Row = Record<string, unknown>

/** Older Dispatches are left unrecorded: their usage logs may be gone. */
const WORKER_USAGE_WINDOW_MS = 30 * 24 * 60 * 60_000

const isRow = (value: unknown): value is Row => typeof value === 'object' && value !== null

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

function timestampMs(value: string | null): number | null {
  const ms = value ? Date.parse(exposeUtcTimestamp(value) ?? value) : Number.NaN
  return Number.isFinite(ms) ? ms : null
}

// A reuse start names no agent; its launch receipt names the one already running there.
const WORKER_AGENT_EXPR = `CASE WHEN json_valid(start_options) THEN COALESCE(
    json_extract(start_options, '$.launch.effective.agent'),
    json_extract(start_options, '$.agent'),
    json_extract(start_options, '$.launch.requested.agent')
  ) END`

/** The agent and worktree from this Dispatch's worker row, else from the Dispatches it follows up. */
function workerStart(
  { db }: OrchestrationDbConnection,
  dispatchId: string
): { agent: string | null; worktreeId: string | null } {
  const start = db.prepare(
    `SELECT ${WORKER_AGENT_EXPR} AS agent, ${WORKER_DISPATCH_WORKTREE_EXPR} AS worktree_id
       FROM worker_dispatches WHERE dispatch_id = ?`
  )
  const followed = db.prepare('SELECT follow_up_of_dispatch_id FROM dispatch_contexts WHERE id = ?')
  const found: { agent: string | null; worktreeId: string | null } = {
    agent: null,
    worktreeId: null
  }
  const seen = new Set<string>()
  for (let id: string | null = dispatchId; id && !seen.has(id) && !found.agent;) {
    seen.add(id)
    const row: Row | undefined = start.get(id)
    found.agent = text(row?.agent)
    found.worktreeId ??= text(row?.worktree_id)
    const prior: Row | undefined = followed.get(id)
    id = text(prior?.follow_up_of_dispatch_id)
  }
  return found
}

function failedBeforeBrief({ db }: OrchestrationDbConnection, dispatchId: string): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM worker_dispatches
          WHERE dispatch_id = ? AND state = 'failed'
            AND stage IN (SELECT value FROM json_each(?))`
      )
      .get(dispatchId, JSON.stringify(BEFORE_BRIEF_STAGES)) !== undefined
  )
}

function assignee(row: Row): ['assignee_orca_session_id' | 'assignee_handle', string | null] {
  const session = text(row.assignee_orca_session_id)
  return session
    ? ['assignee_orca_session_id', session]
    : ['assignee_handle', text(row.assignee_handle)]
}

/** The first later Dispatch in the same provider session: one to the same chat or kept terminal, or
 *  the follow-up that reopened its conversation. A follow-up that started fresh shares nothing. */
function nextDispatch(
  { db }: OrchestrationDbConnection,
  row: Row
): { createdAt: number | null; turnStartedAt: number | null; turnUnknown: boolean } {
  const [column, value] = assignee(row)
  const next: Row | undefined = db
    .prepare(
      `SELECT created_at, turn_started_at FROM dispatch_contexts
        WHERE id <> ?
          AND (${column} = ? OR (follow_up_of_dispatch_id = ?
            AND ${reopenedSessionSql('follow_up_of_dispatch_id', 'dispatch_contexts.id')}))
          AND (julianday(created_at) > julianday(?)
            OR (julianday(created_at) = julianday(?) AND rowid > ?))
        ORDER BY julianday(created_at), rowid
        LIMIT 1`
    )
    .get(
      text(row.id),
      value ?? '',
      text(row.id),
      text(row.created_at),
      text(row.created_at),
      Number(row.row_order)
    )
  // Waiting tasks can be reordered in the chat, so the next turn is the next to start, not to be sent.
  const turn: Row | undefined = db
    .prepare(
      `SELECT MIN(turn_started_at) AS started_at FROM dispatch_contexts
        WHERE ${column} = ? AND turn_started_at > ?`
    )
    .get(value ?? '', text(row.turn_started_at))
  return {
    createdAt: timestampMs(text(next?.created_at)),
    turnStartedAt: timestampMs(text(turn?.started_at)),
    turnUnknown: next !== undefined && text(next.turn_started_at) === null
  }
}

/** A Dispatch continues its worker's session when an earlier one had the same assignee, or when it
 *  reopened the conversation it follows up. */
function continuesEarlierDispatch({ db }: OrchestrationDbConnection, row: Row): boolean {
  const [column, value] = assignee(row)
  // Rows created within one second tie on created_at; insertion order breaks the tie.
  return (
    db
      .prepare(
        `SELECT 1 FROM dispatch_contexts
          WHERE (${column} = ? AND (julianday(created_at) < julianday(?)
              OR (julianday(created_at) = julianday(?) AND rowid < ?)))
            OR (id = ? AND ${reopenedSessionSql('follow_up_of_dispatch_id', 'dispatch_contexts.id')})
          LIMIT 1`
      )
      .get(
        value ?? '',
        text(row.created_at),
        text(row.created_at),
        Number(row.row_order),
        text(row.id)
      ) !== undefined
  )
}

/** Settled Dispatches with no usage yet, newest first, and whether others are still settling. */
export function readWorkerDispatchesAwaitingUsage(
  connection: OrchestrationDbConnection,
  {
    now,
    limit,
    skip = []
  }: {
    now: number
    limit: number
    /** Dispatches cooling down after a failed read, so older ones get their turn. */
    skip?: readonly string[]
  }
): { dispatches: WorkerDispatchAwaitingUsage[]; settling: boolean } {
  const settling =
    connection.db
      .prepare(
        `SELECT 1 FROM dispatch_contexts
          WHERE usage IS NULL AND status NOT IN ('pending', 'dispatched')
            AND julianday(completed_at) > julianday(?)
          LIMIT 1`
      )
      .get(toSqliteUtcTimestamp(now - SETTLE_DELAY_MS)) !== undefined
  const rows: Row[] = connection.db
    .prepare(
      `SELECT id, rowid AS row_order, follow_up_of_dispatch_id, dispatched_at, created_at, turn_started_at,
              completed_at, assignee_handle, assignee_orca_session_id, host_scope,
              (SELECT environment_id FROM federated_dispatches f
                WHERE f.dispatch_id = dispatch_contexts.id) AS environment_id
         FROM dispatch_contexts
        WHERE usage IS NULL AND status NOT IN ('pending', 'dispatched')
          AND julianday(completed_at) BETWEEN julianday(?) AND julianday(?)
          AND id NOT IN (SELECT value FROM json_each(?))
        ORDER BY julianday(completed_at) DESC
        LIMIT ?`
    )
    .all(
      toSqliteUtcTimestamp(now - WORKER_USAGE_WINDOW_MS),
      toSqliteUtcTimestamp(now - SETTLE_DELAY_MS),
      JSON.stringify(skip),
      limit
    )
  const dispatches = rows.flatMap((row) => {
    const id = text(row.id)
    if (!id) {
      return []
    }
    const start = workerStart(connection, id)
    const next = nextDispatch(connection, row)
    return [
      {
        id,
        agent: start.agent,
        worktreeId: start.worktreeId,
        orcaSessionId: text(row.assignee_orca_session_id),
        bound:
          (text(row.assignee_orca_session_id) !== null || text(row.assignee_handle) !== null) &&
          !failedBeforeBrief(connection, id),
        local:
          text(row.environment_id) === null &&
          ['absent', 'local'].includes(readWorkerTerminalHostScope(text(row.host_scope)).kind),
        environmentId: text(row.environment_id),
        resumed: continuesEarlierDispatch(connection, row),
        nextStartedAt: next.createdAt,
        nextTurnStartedAt: next.turnStartedAt,
        nextTurnUnknown: next.turnUnknown,
        startedAt: timestampMs(text(row.dispatched_at) ?? text(row.created_at)),
        turnStartedAt: timestampMs(text(row.turn_started_at)),
        completedAt: timestampMs(text(row.completed_at))
      }
    ]
  })
  return { dispatches, settling }
}

/** Whether the terminal a paired home's Dispatch ran in also served another Dispatch by `until`:
 *  this server's own, or one of any paired home. */
export function readRemoteAttachmentSharesTerminal(
  { db }: OrchestrationDbConnection,
  { dispatchId, until }: { dispatchId: string; until: number | null }
): boolean {
  const own: Row | undefined = db
    .prepare(
      'SELECT terminal_handle, pane_key FROM remote_dispatch_attachments WHERE dispatch_id = ?'
    )
    .get(dispatchId)
  const handle = text(own?.terminal_handle)
  const pane = text(own?.pane_key)
  const before = until === null ? null : toSqliteUtcTimestamp(until)
  return (
    db
      .prepare(
        `SELECT 1 FROM remote_dispatch_attachments
          WHERE dispatch_id <> ? AND (terminal_handle = ? OR pane_key = ?)
            AND (? IS NULL OR julianday(created_at) <= julianday(?))
         UNION ALL
         SELECT 1 FROM dispatch_contexts
          WHERE id <> ? AND (assignee_handle = ? OR assignee_pane_key = ?)
            AND (? IS NULL OR julianday(created_at) <= julianday(?))
         LIMIT 1`
      )
      .get(dispatchId, handle, pane, before, before, dispatchId, handle, pane, before, before) !==
    undefined
  )
}

function parseUsage(value: string | null): WorkerDispatchUsage | null {
  if (!value) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(value)
    if (!isRow(parsed)) {
      return null
    }
    const { agent, resumed, usage } = parsed
    return typeof resumed === 'boolean' && typeof usage === 'object' && usage !== null
      ? {
          agent: text(agent),
          resumed,
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only this module writes the column, from an AutomationRunUsage.
          usage: usage as AutomationRunUsage
        }
      : null
  } catch {
    return null
  }
}

/** The recorded usage of recent worker Dispatches, each once: from its row, else from the history
 *  kept when that row was deleted. */
export function readWorkerDispatchUsage(
  connection: OrchestrationDbConnection,
  { now }: { now: number }
): WorkerDispatchUsage[] {
  const rows: Row[] = connection.db
    .prepare(
      `SELECT usage FROM dispatch_contexts
        WHERE usage IS NOT NULL AND status NOT IN ('pending', 'dispatched')
          AND julianday(completed_at) >= julianday(?1)
       UNION ALL
       SELECT usage FROM worker_usage_history kept
        WHERE julianday(completed_at) >= julianday(?1)
          AND NOT EXISTS (SELECT 1 FROM dispatch_contexts WHERE id = kept.dispatch_id)`
    )
    .all(toSqliteUtcTimestamp(now - WORKER_USAGE_WINDOW_MS))
  return rows.flatMap((row) => parseUsage(text(row.usage)) ?? [])
}
