import type { RuntimeClient } from '../../../runtime/client'
import type { ReleaseStuckInterrupt } from './release-stuck-interrupt'
import {
  classifyReleaseError,
  classifyShowError,
  receiptOutcome,
  recheckSkip,
  SLOW_UNPROVEN_MS,
  SLOW_UNPROVEN_STOP_COUNT,
  UNSENT_STOP_COUNT,
  type ReleaseReceipt,
  type StuckShowResult
} from './release-stuck-plan'
import { plannedCount, type ReleaseStuckReport, type RowResult } from './release-stuck-report'

/** A release may still be running after Ctrl-C; this long lets a near-finished one report. */
const RELEASE_INTERRUPT_GRACE_MS = 2_000
const PROGRESS_EVERY_ROWS = 50
const PROGRESS_EVERY_MS = 3_000

export type LoopDeps = {
  client: Pick<RuntimeClient, 'call'>
  interrupt: ReleaseStuckInterrupt
  now: () => number
  newRequestId: () => string
  progress: ((line: string) => void) | null
}

function row(
  dispatchId: string,
  fields: Partial<RowResult> & Pick<RowResult, 'outcome'>
): RowResult {
  return {
    dispatchId,
    requestId: null,
    state: null,
    reason: null,
    processAction: null,
    errorCode: null,
    ms: 0,
    ...fields
  }
}

/**
 * One release at a time, never another after one whose outcome is unknown: the runtime may still
 * be running it. Only a runtime answer or a provably unsent request lets the loop continue.
 */
export async function releaseStuckCandidates(
  report: ReleaseStuckReport,
  deps: LoopDeps
): Promise<void> {
  const { client, interrupt, now } = deps
  const planned = plannedCount(report)
  const candidates = report.plan?.candidates.slice(0, planned) ?? []
  const started = now()
  let lastProgress = started
  // Separate runs of failures: releases that never left, and re-checks the runtime never answered.
  const unreachable = { release: 0, show: 0 }
  let slowUnproven = 0
  const push = (result: RowResult) => report.results.push(result)
  const unsentFailure = (
    kind: keyof typeof unreachable,
    dispatchId: string,
    code: string,
    ms: number
  ): boolean => {
    push(row(dispatchId, { outcome: 'not_attempted', errorCode: code, ms }))
    unreachable[kind] += 1
    if (unreachable[kind] >= UNSENT_STOP_COUNT) {
      report.stoppedBy = 'runtime_unavailable'
      return true
    }
    return false
  }
  for (const [index, dispatchId] of candidates.entries()) {
    if (interrupt.interrupted) {
      report.stoppedBy = 'interrupted'
      return
    }
    if (
      deps.progress &&
      index > 0 &&
      (index % PROGRESS_EVERY_ROWS === 0 || now() - lastProgress >= PROGRESS_EVERY_MS)
    ) {
      lastProgress = now()
      deps.progress(
        `Releasing ${index.toLocaleString('en-US')}/${planned.toLocaleString('en-US')} · ${Math.round((lastProgress - started) / 1000)}s · Ctrl-C to stop`
      )
    }
    const rowStarted = now()
    const show = await interrupt.race(
      client.call<StuckShowResult>('orchestration.workerShow', { dispatch: dispatchId }),
      0
    )
    if (!show.done) {
      report.stoppedBy = 'interrupted'
      return
    }
    if ('error' in show) {
      const failure = classifyShowError(show.error)
      if (failure.kind === 'unsent') {
        if (unsentFailure('show', dispatchId, failure.code, now() - rowStarted)) {
          return
        }
        continue
      }
      unreachable.show = 0
      push(
        failure.kind === 'changed'
          ? row(dispatchId, { outcome: 'skipped', reason: 'changed' })
          : row(dispatchId, { outcome: 'failed', errorCode: failure.code })
      )
      continue
    }
    unreachable.show = 0
    const skip = recheckSkip(dispatchId, show.value.result)
    if (skip) {
      push(row(dispatchId, { outcome: 'skipped', reason: skip, ms: now() - rowStarted }))
      continue
    }
    const requestId = deps.newRequestId()
    const releaseStarted = now()
    const released = await interrupt.race(
      client.call<ReleaseReceipt>(
        'orchestration.workerRelease',
        { dispatch: dispatchId },
        { orchestrationRequestId: requestId }
      ),
      RELEASE_INTERRUPT_GRACE_MS
    )
    const ms = now() - rowStarted
    const releaseMs = now() - releaseStarted
    if (!released.done) {
      push(row(dispatchId, { outcome: 'unresolved', requestId, errorCode: 'interrupted', ms }))
      report.inFlightDispatchId = dispatchId
      report.stoppedBy = 'interrupted'
      return
    }
    if ('error' in released) {
      const failure = classifyReleaseError(released.error)
      if (failure.kind === 'incompatible') {
        push(
          row(dispatchId, {
            outcome: 'not_attempted',
            errorCode: 'orchestration_migration_required',
            ms
          })
        )
        report.stoppedBy = 'runtime_incompatible'
        return
      }
      if (failure.kind === 'unsent') {
        if (unsentFailure('release', dispatchId, failure.code, ms)) {
          return
        }
        continue
      }
      if (failure.kind === 'unresolved') {
        push(row(dispatchId, { outcome: 'unresolved', requestId, errorCode: failure.code, ms }))
        report.stoppedBy = 'release_unresolved'
        return
      }
      unreachable.release = 0
      push(row(dispatchId, { outcome: 'failed', requestId, errorCode: failure.code, ms }))
      if (failure.stop) {
        report.stoppedBy = 'forbidden'
        return
      }
      continue
    }
    unreachable.release = 0
    const receipt = released.value.result
    const outcome = receiptOutcome(receipt)
    push(
      row(dispatchId, {
        outcome: outcome.outcome,
        requestId,
        state: receipt.state,
        reason:
          outcome.outcome === 'still_stuck'
            ? outcome.stuckReason
            : outcome.outcome === 'kept'
              ? outcome.reason
              : null,
        processAction: receipt.processAction ?? null,
        ms
      })
    )
    // A heuristic over the release alone: a hung terminal inventory costs its 3 s timeout on every unproven row.
    slowUnproven =
      outcome.outcome === 'still_stuck' && releaseMs >= SLOW_UNPROVEN_MS ? slowUnproven + 1 : 0
    if (slowUnproven >= SLOW_UNPROVEN_STOP_COUNT) {
      report.stoppedBy = 'terminal_service_unresponsive'
      return
    }
  }
  if (planned < (report.plan?.candidates.length ?? 0)) {
    report.stoppedBy = 'limit'
  }
}
