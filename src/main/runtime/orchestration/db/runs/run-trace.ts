import { ORCHESTRATION_TRACE_DISPATCH_LIMIT as limit } from '#shared/orchestration/orchestration-run-pagination'
import type { selectRunTraceRows } from './run-trace-rows'
import {
  compatibleOutcome,
  projectTraceLinks,
  RunTrace,
  type RunTraceClock
} from '#shared/orchestration/orchestration-run-trace'
import { OrchestrationError } from '../../orchestration-error'
import { parseWorkerTerminalPriorOwnerIds } from '../pane-key-match'
import * as query from './run-trace-query'

function conflict(): never {
  throw new OrchestrationError('run_trace_conflict', 'Inconsistent Dispatch history.')
}

type TraceRows = ReturnType<typeof selectRunTraceRows>
function requireRun(rows: TraceRows) {
  const run = rows[0]
  if (!run) {
    throw new OrchestrationError('run_not_found', 'No matching non-legacy Run on this host.')
  }
  if (rows.length > limit || run.placementCount === limit + 1 || run.mirrorCount === limit + 1) {
    throw new OrchestrationError(
      'run_trace_too_large',
      'Too many Dispatches, remote placements or remote mirrors.'
    )
  }
  return run
}

function dispatchWindow(row: TraceRows[number], latestEnd: number) {
  const startMs = query.recordedMs(row.created)
  const issued = query.recordedMs(row.issued)
  const upper = query.upper(startMs, row.created)
  const first = Math.max(startMs ?? 0, issued ?? 0)
  const last = Math.min(upper, query.upper(issued, row.issued))
  // Both timestamps come from one insert. Inconsistent evidence cannot refine the creation time.
  const consistent = !!startMs && !!issued && first <= Math.min(last, latestEnd)
  return {
    startMs,
    startRounded: startMs !== null && upper > startMs,
    first: consistent ? first : (startMs ?? 0),
    last: consistent ? last : upper,
    consistent
  }
}

export function projectRunTrace(rows: TraceRows, runId: string) {
  const run = requireRun(rows)
  const created = query.recordedMs(run.runCreated)
  const tracked = query.recordedMs(run.tracked)
  const removed = run.removed === 1
  const remoteGap =
    run.placementCount !== 0 || rows.some((row) => row.remote === 1 || row.host === 2)
  const remote = remoteGap || rows.some((row) => row.host === 1)
  let incomplete = !created || !tracked || tracked > created || removed || remoteGap
  // A transfer keeps the original creation time and records each previous owner in order.
  const custodyByOwner = new Map<
    string,
    { origin: string; created: unknown; previous?: string; latest: number }
  >()
  for (const row of rows) {
    if (row.originId === null) {
      continue
    }
    const owners =
      typeof row.priorOwnerIds === 'string' && parseWorkerTerminalPriorOwnerIds(row.priorOwnerIds)
    if (
      !owners ||
      owners.length >= limit ||
      typeof row.dispatchId !== 'string' ||
      (owners[0] ?? row.dispatchId) !== row.originId
    ) {
      incomplete = true
      continue
    }
    let latest = Infinity
    for (const value of [row.custodyUpdated, row.released, row.requested]) {
      if (value !== null) {
        const at = query.recordedMs(value)
        incomplete ||= !at || at > latest
        latest = Math.min(latest, query.upper(at, value))
      }
    }
    for (const [index, id] of [...owners, row.dispatchId].entries()) {
      incomplete ||= custodyByOwner.has(id)
      custodyByOwner.set(id, {
        origin: owners[0] ?? row.dispatchId,
        created: index ? null : row.custodyCreated,
        latest,
        previous: owners[index - 1]
      })
    }
  }
  let activeCount = 0
  const attempts: unknown[] = []
  const clocks: RunTraceClock[] = []
  const assignments = new Map<string, { from: number; until: number }>()
  for (const row of rows) {
    if (row.conflict === 1 || row.ownership === 'conflict') {
      conflict()
    }
    incomplete ||= row.ownership === 'incomplete'
    if (!row.present) {
      continue
    }
    const endMs = query.recordedMs(row.settled)
    const task = query.recordedMs(row.taskCreated)
    const worker = query.recordedMs(row.workerCreated)
    const updated = query.recordedMs(row.workerUpdated)
    const updatedUpper = query.upper(updated, row.workerUpdated)
    const revoked = query.recordedMs(row.revoked)
    const workerUpper = query.upper(worker, row.workerCreated)
    const taskUpper = query.upper(task, row.taskCreated)
    const latestEnd = query.upper(endMs, row.settled)
    const claim = dispatchWindow(row, latestEnd)
    const { startMs } = claim
    // A definitively reversed interval is unusable. A rounded end can still constrain the Worker.
    const reversed = startMs !== null && startMs > latestEnd
    const endUpper = reversed ? Infinity : latestEnd
    const revokedUpper = query.upper(revoked, row.revoked)
    const earliestWorker = Math.max(task ?? 0, claim.first, worker ?? 0)
    if (
      (task && task > Math.min(claim.last, workerUpper, endUpper)) ||
      (row.workerState &&
        !reversed &&
        earliestWorker > Math.min(latestEnd, revokedUpper, updatedUpper)) ||
      claim.first > workerUpper
    ) {
      conflict()
    }
    const running = row.dispatchStatus === 'pending' || row.dispatchStatus === 'dispatched'
    if (
      !compatibleOutcome(row.dispatchStatus, row.workerState) ||
      (running && query.terminal(row.dispatchStatus, row.workerState))
    ) {
      conflict()
    }
    if (running || query.activeWorker(row.workerState)) {
      activeCount++
      incomplete = true
      continue
    }
    // Stop and failed federated starts can update the Worker before the Dispatch.
    const settlesLast = row.workerState === 'stopped' || row.federatedFailure === 1
    if (!settlesLast && endMs && endMs > updatedUpper) {
      conflict()
    }
    // Boot and late federation observations can record only one side of a terminal assignment.
    if (row.mismatch === 1) {
      if (row.provisional === 1) {
        incomplete = true
        continue
      }
      conflict()
    }
    if (!row.taskStatus || !row.workerState || !startMs || !endMs || startMs > endMs) {
      incomplete = true
      continue
    }
    if (typeof row.dispatchId !== 'string') {
      conflict()
    }
    const owner = custodyByOwner.get(row.dispatchId)
    const custody = query.recordedMs(owner?.created)
    // A transfer or a release request requires a settled owner.
    const lastHandover = owner?.latest ?? Infinity
    const settledBy = row.originId === null || row.requested !== null ? lastHandover : Infinity
    incomplete ||= Math.max(endMs, revoked ?? 0) > settledBy
    const authorityUpper = Math.min(revokedUpper, updatedUpper, settledBy)
    // External custody dates assignment. A transfer bounds both the recipient and prior owners.
    const from = Math.max(
      earliestWorker,
      // Released resources still date the origin, but no longer prove a disjoint assignment.
      row.released === null ? (custody ?? 0) : 0,
      row.external === 1
        ? 0
        : Math.min(endMs, authorityUpper, owner?.previous ? lastHandover : Infinity)
    )
    const until = Math.min(latestEnd, settlesLast ? Infinity : updatedUpper, settledBy)
    if (typeof row.priorAssignments === 'string') {
      incomplete ||= row.priorAssignments.split(',').some((id) => {
        // An explicit transfer chain already orders these assignments.
        if (owner && owner.origin === custodyByOwner.get(id)?.origin) {
          return false
        }
        const prior = assignments.get(id)
        return prior && prior.from < until && from < prior.until
      })
    }
    assignments.set(row.dispatchId, { from, until })
    clocks.push({
      previousOwner: owner?.previous,
      lastHandover,
      custody: custody ?? 0,
      worker: worker ?? 0,
      workerUpper: Math.min(workerUpper, query.upper(custody, owner?.created)),
      revoked: revoked ?? 0,
      authorityUpper,
      claim: Math.max(task ?? 0, created ?? 0, claim.first),
      claimUpper: claim.last,
      taskUpper
    })
    const earlyStop = row.workerState === 'stopped' || row.workerState === 'abandoned'
    incomplete ||=
      !task ||
      !claim.consistent ||
      !worker ||
      !updated ||
      (owner !== undefined && owner.created !== null && !custody) ||
      (row.preBoot === 1 && !owner) ||
      (owner?.previous !== undefined && row.assigned !== 1) ||
      row.brokenChain === 1 ||
      !revoked ||
      (row.workerState === 'stopped' && revoked > updatedUpper) ||
      (created !== null && Math.min(taskUpper, claim.last, workerUpper, endUpper) < created) ||
      revoked > endMs + 1 ||
      (!earlyStop && revoked < endMs)
    attempts.push({
      ...row,
      startMs,
      endMs,
      startRounded: claim.startRounded,
      endRounded: endUpper > endMs
    })
  }
  const coverage = {
    active: activeCount > 0,
    incomplete,
    remote,
    remoteHeld: run.remoteHeld === 1,
    removed
  }
  if (!attempts.length) {
    throw new OrchestrationError(
      'run_trace_unavailable',
      'No timed, settled Workers on this host.',
      coverage
    )
  }
  const parsed = RunTrace.safeParse({
    runId,
    ...coverage,
    retained: rows.length,
    activeCount,
    attempts
  })
  if (!parsed.success) {
    conflict()
  }
  return projectTraceLinks(parsed.data, clocks)
}
