import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  getRemoteDispatch,
  type RemoteDispatchRow
} from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { stillLost } from '../../runtime/rpc/methods/orchestration/worker/move/resume-candidates'

/** How a fleet run ended, as its owner's run history records it. */
export type FleetRunOutcome =
  | { kind: 'completed'; report: string | null }
  | { kind: 'failed'; reason: string }
  | { kind: 'lost' }

const POLL_MS = 15_000
/** A run whose row stops changing is read less often, up to this. */
const MAX_POLL_MS = 120_000

export type FleetWatchDeps = {
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  }
  after?: (run: () => void, ms: number) => { cancel: () => void }
  isLost?: (dispatchId: string) => boolean
}

/** The outcome a settled or lost Dispatch already has; null while it still runs. */
export function fleetRunOutcomeOf(
  record: Pick<RemoteDispatchRow, 'status' | 'worker_state' | 'last_failure' | 'last_report'>,
  lost: boolean
): FleetRunOutcome | null {
  if (record.worker_state === 'succeeded') {
    return { kind: 'completed', report: record.last_report }
  }
  if (record.worker_state && ['failed', 'stopped', 'abandoned'].includes(record.worker_state)) {
    return { kind: 'failed', reason: record.last_failure ?? record.worker_state }
  }
  if (record.worker_state === null && !['pending', 'dispatched'].includes(record.status)) {
    return record.status === 'completed'
      ? { kind: 'completed', report: record.last_report }
      : { kind: 'failed', reason: record.last_failure ?? record.status }
  }
  return lost ? { kind: 'lost' } : null
}

/** Follows a fleet run's Dispatch here, on its owner's computer, until it settles or its host is lost. */
export function watchFleetRun(deps: FleetWatchDeps, dispatchId: string): Promise<FleetRunOutcome> {
  const after =
    deps.after ??
    ((run, ms) => {
      const timer = setTimeout(run, ms)
      timer.unref?.()
      return { cancel: () => clearTimeout(timer) }
    })
  const isLost = deps.isLost ?? ((id) => stillLost(deps.runtime, id))
  return new Promise((resolve) => {
    let timer: { cancel: () => void } | null = null
    let settled = false
    const settle = (outcome: FleetRunOutcome) => {
      settled = true
      timer?.cancel()
      resolve(outcome)
    }
    let delay = POLL_MS
    let seen = ''
    const check = () => {
      if (settled) {
        return
      }
      inspect()
      if (!settled) {
        timer = after(check, delay)
      }
    }
    const inspect = () => {
      const record = getRemoteDispatch(
        deps.runtime.parts.orchestration.getOrchestrationDb(),
        dispatchId
      )
      const state = record
        ? `${record.worker_state}|${record.status}|${record.progress_updated_at}|${record.updated_at}`
        : ''
      delay = state === seen ? Math.min(delay * 2, MAX_POLL_MS) : POLL_MS
      seen = state
      if (!record) {
        settle({ kind: 'failed', reason: 'Orca no longer has a record of this run.' })
        return
      }
      const outcome = fleetRunOutcomeOf(record, isLost(dispatchId))
      if (outcome) {
        settle(outcome)
      }
    }
    check()
  })
}
