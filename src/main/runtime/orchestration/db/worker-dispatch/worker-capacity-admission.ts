// How many supervised workers this host runs now, and the refusal of a start past its limit.
// The starting Dispatch row is the reservation: it is counted from the moment it is written.

import { SETUP_AGENT_WAIT_TIMEOUT_SECONDS } from '../../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { projectLiveness } from '../../../../../shared/orchestration/fleet/orchestration-fleet-worker-projection'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { resolveWorkerStartClientTimeoutMs } from '../../../../../shared/orchestration/orchestration-timing-budgets'
import {
  WORKER_CAPACITY_EXCEEDED_CODE,
  type WorkerCapacityLimits
} from '../../../../../shared/orchestration/workers/worker-capacity'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import { SQLITE_UTC_TIMESTAMP_RE } from '../utc-timestamp'
import { WORKER_AWAITING_AGENT_STAGE } from './worker-awaiting-agent-stage'

/** A worker begun before this host's Orca restarted, asked whether it is running now. */
export type WorkerFromEarlierRuntime = {
  dispatchId: string
  agentTerminalHandle: string
  processIncarnation: string | null
}

export type WorkerCapacityRequest = {
  limits: WorkerCapacityLimits
  /** The project the new worker runs in; null for a folder workspace, which only the host limit covers. */
  repoId: string | null
  /** This Orca's runtime ID: a row stamped with another began before the host restarted. */
  runtimeEpoch: string
  nowMs: number
  /** Only a worker the host sees running counts after a restart; one it cannot verify does not. */
  runsAfterRestart: (worker: WorkerFromEarlierRuntime) => boolean
}

export type WorkerCapacityUse = {
  live: number
  maxLive: number | null
  /** The request's project; `max` null when it has no limit of its own. */
  repo: { id: string; live: number; max: number | null } | null
}

type CandidateRow = {
  dispatch_id: string
  state: string
  stage: string
  runtime_epoch: string | null
  updated_at: string
  agent_terminal_handle: string | null
  worktree_id: string | null
  repo_id: string | null
  timeout_ms: number | null
  dispatch_status: string
  termination_reason: string | null
  process_incarnation: string | null
}

// The open states use idx_worker_dispatches_recoverable; settled Dispatches and a legacy
// federated start, whose worker runs on its server, never hold a place here.
const CANDIDATES_SQL = `
  SELECT w.dispatch_id, w.state, w.stage, w.runtime_epoch, w.updated_at, w.agent_terminal_handle,
         w.worktree_id,
         json_extract(w.start_options, '$.capacityRepoId') AS repo_id,
         json_extract(w.start_options, '$.timeoutMs') AS timeout_ms,
         d.status AS dispatch_status, d.termination_reason, d.process_incarnation
    FROM worker_dispatches w
    JOIN dispatch_contexts d ON d.id = w.dispatch_id
   WHERE w.state IN ('starting', 'ready', 'start_unknown', 'stopping', 'stop_unknown')
     AND d.status IN ('pending', 'dispatched')
     AND NOT EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = w.dispatch_id)`

function sqliteUtcMs(timestamp: string): number | null {
  return SQLITE_UTC_TIMESTAMP_RE.test(timestamp)
    ? Date.parse(`${timestamp.replace(' ', 'T')}Z`)
    : null
}

/** A start still in flight holds its place for as long as its caller waits for it, or for its
 *  setup while the agent waits on it; past that it is an orphan and frees the place. */
function startingHoldsPlace(row: CandidateRow, nowMs: number): boolean {
  const since = sqliteUtcMs(row.updated_at)
  if (since === null) {
    return true
  }
  const timeoutMs =
    typeof row.timeout_ms === 'number' && row.timeout_ms > 0 ? row.timeout_ms : undefined
  const holdMs =
    row.stage === WORKER_AWAITING_AGENT_STAGE
      ? SETUP_AGENT_WAIT_TIMEOUT_SECONDS * 1000
      : resolveWorkerStartClientTimeoutMs(timeoutMs)
  return nowMs - since <= holdMs
}

function occupiesPlace(row: CandidateRow, request: WorkerCapacityRequest): boolean {
  const liveness = projectLiveness(
    {
      workerStage: row.stage,
      workerState: row.state,
      dispatchStatus: row.dispatch_status,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column holds TerminalExitCause kinds; projectLiveness compares it to string constants only.
      terminationReason: row.termination_reason as never,
      resource: null
    },
    undefined,
    request.nowMs
  )
  if (liveness.verdict === 'exited') {
    return false
  }
  const handle = row.agent_terminal_handle
  // A start cut before it bound a terminal or chat never handed over its brief: nothing runs.
  if (row.state === 'start_unknown' && !handle) {
    return false
  }
  if (row.runtime_epoch === request.runtimeEpoch) {
    return row.state === 'starting' ? startingHoldsPlace(row, request.nowMs) : true
  }
  // Begun before the restart: a start never finished, and anything else counts only while it runs.
  if (row.state === 'starting' || !handle) {
    return false
  }
  return request.runsAfterRestart({
    dispatchId: row.dispatch_id,
    agentTerminalHandle: handle,
    processIncarnation: row.process_incarnation
  })
}

/** The live workers on this host, overall and in the request's project. */
export function readWorkerCapacityUse(
  db: OrchestrationDb,
  request: WorkerCapacityRequest
): WorkerCapacityUse {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: CANDIDATES_SQL selects exactly CandidateRow's columns.
  const rows = db.db.prepare(CANDIDATES_SQL).all() as CandidateRow[]
  let live = 0
  let repoLive = 0
  for (const row of rows) {
    if (!occupiesPlace(row, request)) {
      continue
    }
    live += 1
    // Stamped at the start when a limit was set; otherwise its worktree names the project.
    const repoId =
      row.repo_id ?? (row.worktree_id ? getRepoIdFromWorktreeId(row.worktree_id) : null)
    if (request.repoId !== null && repoId === request.repoId) {
      repoLive += 1
    }
  }
  return {
    live,
    maxLive: request.limits.maxLive,
    repo:
      request.repoId === null
        ? null
        : {
            id: request.repoId,
            live: repoLive,
            max: request.limits.perRepo[request.repoId] ?? null
          }
  }
}

/** Refuses a start that would pass a limit. Run inside the start's own write transaction, so two
 *  starts cannot both take the last place: the second sees the first one's starting row. */
export function assertWorkerCapacity(db: OrchestrationDb, request: WorkerCapacityRequest): void {
  const use = readWorkerCapacityUse(db, request)
  const hostFull = use.maxLive !== null && use.live >= use.maxLive
  const { repo } = use
  const fullRepo = repo && repo.max !== null && repo.live >= repo.max ? repo : null
  if (!hostFull && !fullRepo) {
    return
  }
  const limit = fullRepo
    ? `project ${fullRepo.id} already has ${fullRepo.live} live of its ${fullRepo.max}`
    : `it already runs ${use.live} live of its ${use.maxLive}`
  throw new OrchestrationError(
    WORKER_CAPACITY_EXCEEDED_CODE,
    `This host's worker limit is reached: ${limit}. Start the worker after one finishes or is released, or raise the limit with orca orchestration capacity-set. No effects were applied.`,
    { effectsApplied: false, ...use }
  )
}
