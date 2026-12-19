// Worker token usage per Dispatch, kept on its dispatch_contexts row for prompt cache hit rates (#50919).
// Electron-free: the reads run on the orchestration reader thread (or in place for in-memory test DBs).

import type { OrchestrationDbConnection } from '../../db/orchestration-db'
import type { AutomationRunUsage } from '../../../../../shared/automations/history/automation-run'
import {
  promptCacheTokens,
  summarizePromptCache,
  type PromptCacheSummary
} from '../../../../../shared/agent-usage/prompt-cache/prompt-cache-stats'
import { readWorkerTerminalHostScope } from '../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import { WORKER_AWAITING_AGENT_STAGE } from '../../db/worker-dispatch/worker-awaiting-agent-stage'
import { WORKER_DISPATCH_WORKTREE_EXPR } from '../../db/worker-dispatch/worker-created-worktrees'
import { exposeUtcTimestamp, toSqliteUtcTimestamp } from '../../db/utc-timestamp'

/** What one settled Dispatch cost, as its row stores it. */
export type WorkerDispatchUsage = {
  /** The agent the worker started with; null when the Dispatch was not a local worker's. */
  agent: string | null
  /** The worker's session had served an earlier Dispatch, so this one continued it. */
  resumed: boolean
  usage: AutomationRunUsage
}

export type WorkerDispatchAwaitingUsage = {
  id: string
  agent: string | null
  worktreeId: string | null
  orcaSessionId: string | null
  /** A chat or terminal took the Dispatch and got its brief; a start that failed before that ran no agent. */
  bound: boolean
  /** It ran on this machine (or its WSL); a remote host's usage logs are not read here. */
  local: boolean
  /** The paired server it ran on, which reads its usage logs for this host. */
  environmentId: string | null
  resumed: boolean
  /** When a later Dispatch to the same chat or terminal was created; its turns are not this
   *  Dispatch's. Null when none was. */
  nextStartedAt: number | null
  startedAt: number | null
  completedAt: number | null
}

type Row = Record<string, unknown>

/** Rows are recorded after settling, so the agent's usage log has its last turn (#30337) and the
 *  responses after its report are in. */
export const SETTLE_DELAY_MS = 90_000
/** How long after a Dispatch ends a whole-session meter still takes the session as its. */
export const SESSION_METER_TAIL_MS = 5 * 60_000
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

/** Start stages before Orca types the brief. A never-ready start keeps its terminal, bound so it can
 *  be released, but its agent never ran. */
export const BEFORE_BRIEF_STAGES = [
  'terminal_creating',
  'terminal_create',
  'terminal_readying',
  'setup_start',
  'setup_failed',
  'setup_settled',
  'setup_wait',
  WORKER_AWAITING_AGENT_STAGE,
  'agent_readiness'
]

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

/** The first later Dispatch to the same assignee: the same chat or kept terminal, so the same
 *  provider session. A follow-up that started fresh has its own assignee and shares nothing. */
function nextStartedAt({ db }: OrchestrationDbConnection, row: Row): number | null {
  const [column, value] = assignee(row)
  const next: Row | undefined = db
    .prepare(
      `SELECT created_at FROM dispatch_contexts
        WHERE id <> ? AND ${column} = ?
          AND (julianday(created_at) > julianday(?)
            OR (julianday(created_at) = julianday(?) AND rowid > ?))
        ORDER BY julianday(created_at), rowid
        LIMIT 1`
    )
    .get(
      text(row.id),
      value ?? '',
      text(row.created_at),
      text(row.created_at),
      Number(row.row_order)
    )
  return timestampMs(text(next?.created_at))
}

/** A Dispatch continues its worker's session when an earlier one had the same assignee; a follow-up
 *  that started fresh, in a new chat or terminal, does not. */
function continuesEarlierDispatch({ db }: OrchestrationDbConnection, row: Row): boolean {
  const [column, value] = assignee(row)
  if (!value) {
    return false
  }
  // Rows created within one second tie on created_at; insertion order breaks the tie.
  return (
    db
      .prepare(
        `SELECT 1 FROM dispatch_contexts
          WHERE ${column} = ? AND (julianday(created_at) < julianday(?)
            OR (julianday(created_at) = julianday(?) AND rowid < ?))
          LIMIT 1`
      )
      .get(value, text(row.created_at), text(row.created_at), Number(row.row_order)) !== undefined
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
      `SELECT id, rowid AS row_order, follow_up_of_dispatch_id, dispatched_at, created_at,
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
        nextStartedAt: nextStartedAt(connection, row),
        startedAt: timestampMs(text(row.dispatched_at) ?? text(row.created_at)),
        completedAt: timestampMs(text(row.completed_at))
      }
    ]
  })
  return { dispatches, settling }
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

/** The recorded usage of recent worker Dispatches. */
export function readWorkerDispatchUsage(
  connection: OrchestrationDbConnection,
  { now }: { now: number }
): WorkerDispatchUsage[] {
  const rows: Row[] = connection.db
    .prepare(
      `SELECT usage FROM dispatch_contexts
        WHERE usage IS NOT NULL AND status NOT IN ('pending', 'dispatched')
          AND julianday(completed_at) >= julianday(?)`
    )
    .all(toSqliteUtcTimestamp(now - WORKER_USAGE_WINDOW_MS))
  return rows.flatMap((row) => parseUsage(text(row.usage)) ?? [])
}

/** Hit rates per agent; Dispatches of no local worker are left out. */
export function summarizeWorkerPromptCache(
  recorded: readonly WorkerDispatchUsage[]
): { agent: string; summary: PromptCacheSummary }[] {
  const byAgent = new Map<string, WorkerDispatchUsage[]>()
  for (const entry of recorded) {
    if (!entry.agent) {
      continue
    }
    const runs = byAgent.get(entry.agent)
    if (runs) {
      runs.push(entry)
    } else {
      byAgent.set(entry.agent, [entry])
    }
  }
  return [...byAgent].map(([agent, runs]) => ({
    agent,
    summary: summarizePromptCache(
      runs.map(({ resumed, usage }) => ({
        resumed,
        tokens: usage.status === 'known' ? promptCacheTokens(usage) : null
      }))
    )
  }))
}
