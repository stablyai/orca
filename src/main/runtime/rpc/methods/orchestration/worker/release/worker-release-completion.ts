import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type {
  WorkerTerminalArchiveKind,
  WorkerTerminalResourceRow,
  WorkerTerminalRetainedReason
} from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import {
  releaseCommitFieldsForCapturedArchive,
  releaseCommitFieldsForStoredArchive
} from '../../../../../orchestration/workers/archives/worker-output-archive'
import type { WorkerTerminalReleaseRuntime } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'
import { describeUnconfirmedAgentStop } from '../../../../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { inspectWorkerTerminal } from '../observation/worker-observation'
import { orchestrationTimestampToMs } from '../output/worker-output'
import {
  archiveSummary,
  receiptForUnchangedRelease,
  unknownWriteApplied
} from './worker-terminal-resource-presentation'
import { classifyWorkerTerminalCloseError } from './worker-release-close-error'
import { workerTerminalLeaseIsCurrent } from './worker-terminal-release-lease'
import { resolveStructuredWorkerForDispatch } from '../../structured-workers/orchestration-structured-worker-lifecycle'
import {
  answerStructuredReleaseRejection,
  stopStructuredWorkerForRelease
} from './structured-worker-release-stop'
import { structuredWorkerSessionForgotten } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-session-forgotten'
import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import { captureWorkerReleaseArchive } from './worker-release-archive-capture'
import { settleProvenExitedWorkerTerminal } from './worker-release-proven-exit'
import {
  WorkerTerminalReleaseSingleFlight,
  type WorkerTerminalReleaseFlight
} from './worker-terminal-release-single-flight'
import {
  classifyReleaseRow,
  holdsReleaseIntent,
  isStillReleasing,
  receiptForReleaseRow,
  retainUnproven
} from './worker-release-admission'
import { releaseUnknownRecovery } from './worker-release-unknown-recovery'
import { yieldAutoReleaseToWorkingAgent } from '../../../../../orchestration/terminal-authority/release/worker-terminal-auto-release-working-yield'
import { closeWorkerBoundTerminals } from './worker-bound-terminal-close'

export type WorkerReleaseReceipt = {
  dispatchId: string
  state: 'released' | 'already_released' | 'retained' | 'release_pending' | 'release_unknown'
  reason?: WorkerTerminalRetainedReason
  processAction: 'closed_agent_terminal' | 'closed_exited_terminal' | 'none'
  archive: { source: string | null; status: string | null } | null
  recovery?: string
  lastError?: string
}

type WorkerTerminalReleaseArgs = {
  runtime: WorkerTerminalReleaseRuntime
  db: OrchestrationDb
  dispatchId: string
  resource: WorkerTerminalResourceRow
  /** The keep-open revision read with `resource`; a keep-open since then supersedes this release. */
  admittedAttempt: number
  mode?: 'interactive' | 'recovery'
  /** Set when the worker reopens right after, so what it opened stays. */
  keepBound?: boolean
}

const localReleases = new WorkerTerminalReleaseSingleFlight<WorkerReleaseReceipt>()

// Shared RPC/recovery completion: prove exact identity, archive output, close only its terminal, then settle.
export function completeWorkerTerminalRelease(
  args: WorkerTerminalReleaseArgs
): Promise<WorkerReleaseReceipt> {
  // Keyed by custody too: a successor's release never joins, or answers for, its predecessor's.
  const key = `${args.resource.id}\u0000${args.dispatchId}`
  const start = (flight: WorkerTerminalReleaseFlight) => startRelease(args, flight)
  const shared = localReleases.enqueue(args.runtime, key, args.admittedAttempt, args.mode, start)
  if (shared.role === 'leader') {
    return shared.promise
  }
  // A joined call shares the one proof and completion, but only the call that made the transition reports it.
  return shared.promise.then((receipt) =>
    receipt.state === 'released'
      ? { ...receipt, state: 'already_released', processAction: 'none' }
      : receipt
  )
}

async function startRelease(
  args: WorkerTerminalReleaseArgs,
  flight: WorkerTerminalReleaseFlight
): Promise<WorkerReleaseReceipt> {
  const { db, dispatchId, resource, admittedAttempt } = args
  // Queued behind an older generation: start only if no keep-open overtook this request meanwhile.
  const gate = flight.queued
    ? classifyReleaseRow(db, dispatchId, resource.id, admittedAttempt)
    : undefined
  if (gate?.kind === 'answered') {
    return gate.receipt
  }
  const receipt = await completeWorkerTerminalReleaseOnce(
    gate ? { ...args, resource: gate.row } : args,
    flight
  )
  if (flight.recoveryRequested) {
    // This custody only, and only while the revision it served holds; its own settle is final.
    const served = receipt.state === 'released' ? undefined : flight.servedGeneration
    db.recordWorkerTerminalRecoveryAttempt(resource.id, dispatchId, served)
  }
  if (receipt.state === 'released' && !args.keepBound) {
    await closeWorkerBoundTerminals(args.runtime, db, resource.origin_dispatch_id)
  }
  return receipt
}

async function completeWorkerTerminalReleaseOnce(
  args: WorkerTerminalReleaseArgs,
  flight: WorkerTerminalReleaseFlight
): Promise<WorkerReleaseReceipt> {
  const { runtime, db, dispatchId, resource, admittedAttempt } = args
  if (isStructuredWorkerHandle(resource.terminal_handle)) {
    // Install the structured host after restart before observation/archive reads.
    // Follow-up: restore redrive subscriptions too; until then parked mail waits for its next arrival.
    await runtime.ensureStructuredAgentSessionHost().catch((error: unknown) => {
      console.warn(
        '[orchestration] structured host install failed before release',
        dispatchId,
        error
      )
    })
  }
  const worker = db.getWorkerDispatch(dispatchId)
  if (!worker || worker.agent_terminal_handle !== resource.terminal_handle) {
    return retainUnproven(db, dispatchId, resource.id, admittedAttempt)
  }
  const observation = await inspectWorkerTerminal(runtime, db, dispatchId)
  // Use inspectWorkerTerminal's proven live handle, including incarnation-fenced remints.
  const terminalHandle = observation.terminalHandle ?? resource.terminal_handle
  if (observation.status === 'identity_changed') {
    return retainUnproven(db, dispatchId, resource.id, admittedAttempt)
  }
  const chatForgotten = await structuredWorkerSessionForgotten(resource.process_incarnation)
  if (observation.status === 'missing' || observation.status === 'unattached' || chatForgotten) {
    // After remint fails, proven incarnation death settles before recovery deferral; never leave dead workers release_pending.
    const exited = await settleProvenExitedWorkerTerminal({
      runtime,
      db,
      dispatchId,
      resource,
      chatForgotten
    })
    if (exited) {
      return {
        dispatchId,
        state: 'released',
        processAction: 'none',
        archive: archiveSummary(exited)
      }
    }
    // A keep-open, transfer or newer release that landed during the proof wins; report it rather than an unresolved release.
    const admission = classifyReleaseRow(db, dispatchId, resource.id, admittedAttempt)
    if (admission.kind === 'answered') {
      return admission.receipt
    }
    if (args.mode === 'recovery') {
      // Incomplete startup/reconnect inventory proves no death; defer.
      return {
        dispatchId,
        state: 'release_pending',
        processAction: 'none',
        archive: archiveSummary(admission.row),
        recovery:
          'The recorded terminal has not been rediscovered yet; recovery will retry after the next terminal inventory.'
      }
    }
    // An unresolved handle may be re-homed; require exact observation before claiming release.
    const unknown = db.markWorkerTerminalReleaseUnknown(
      resource.id,
      'The recorded terminal no longer resolves; whether its process is gone cannot be proven.',
      dispatchId
    )
    if (!unknownWriteApplied(unknown, dispatchId)) {
      return receiptForUnchangedRelease(dispatchId, unknown)
    }
    return {
      dispatchId,
      state: 'release_unknown',
      processAction: 'none',
      archive: archiveSummary(unknown),
      lastError: unknown.release_error ?? undefined,
      recovery: releaseUnknownRecovery(dispatchId)
    }
  }

  // The observation awaited: a keep-open, transfer or newer release may have landed. Nothing below, from
  // the resume capture to the close, may act on any release but the one admitted.
  const admission = classifyReleaseRow(db, dispatchId, resource.id, admittedAttempt)
  if (admission.kind === 'answered') {
    return admission.receipt
  }
  if (!workerTerminalLeaseIsCurrent(runtime, db, dispatchId, resource, terminalHandle)) {
    return retainUnproven(db, dispatchId, resource.id, admittedAttempt)
  }
  const archive = db.getWorkerTerminalArchive(dispatchId)
  const structured = resolveStructuredWorkerForDispatch(db, dispatchId)
  let recorded: { kind: WorkerTerminalArchiveKind; content: string } | undefined
  let stored = archive ? releaseCommitFieldsForStoredArchive(archive) : undefined
  if (!stored) {
    const capture = captureWorkerReleaseArchive({
      db,
      resource,
      runtime,
      dispatchId,
      terminalHandle,
      attachedAtMs: orchestrationTimestampToMs(worker.created_at),
      structuredWorker: structured
    })
    if ('receipt' in capture) {
      return capture.receipt
    }
    const { kind, content, ...fields } = releaseCommitFieldsForCapturedArchive(capture.captured)
    recorded = { kind, content }
    stored = fields
  }
  const archiveSource = stored.archiveSource
  const archiveStatus = stored.archiveStatus
  const commit = db.commitAdmittedWorkerTerminalRelease({
    dispatchId,
    resourceId: resource.id,
    ...recorded,
    archiveSource,
    archiveStatus,
    expectedAttempt: admittedAttempt
  })
  if (commit.outcome === 'refused') {
    return receiptForReleaseRow(db, dispatchId, resource.id, admittedAttempt)
  }
  const committed = commit.resource
  const releasing = !isStillReleasing(committed, dispatchId)
    ? committed
    : !workerTerminalLeaseIsCurrent(runtime, db, dispatchId, committed, terminalHandle)
      ? db.revertWorkerTerminalReleaseToRetained(resource.id, 'identity_unproven', dispatchId)
      : yieldAutoReleaseToWorkingAgent(runtime, committed)
  if (!isStillReleasing(releasing, dispatchId)) {
    return receiptForReleaseRow(db, dispatchId, resource.id, admittedAttempt)
  }
  if (structured) {
    // Outside the PTY catch below: a rejected structured stop is never exit evidence.
    const lane = { admitted: false }
    const stop = { structured, dispatchId, resource, runtime, db, admittedAttempt, lane }
    return stopStructuredWorkerForRelease({ ...stop, archiveSource, archiveStatus }).catch(
      (error: unknown) => answerStructuredReleaseRejection({ ...stop, error })
    )
  }
  try {
    // Nothing awaited since the commit: from here a newer request shares this close.
    flight.markAccepted()
    const close = await runtime.closeTerminal(terminalHandle)
    if (!close.ptyKilled) {
      const reason = describeUnconfirmedAgentStop(close)
      const unknown = db.markWorkerTerminalReleaseUnknown(resource.id, reason, dispatchId)
      if (!unknownWriteApplied(unknown, dispatchId)) {
        return receiptForUnchangedRelease(dispatchId, unknown, 'closed_agent_terminal')
      }
      return {
        dispatchId,
        state: 'release_unknown',
        processAction: 'closed_agent_terminal',
        // The row as it is now: a Keep open since the capture may have dropped that output record.
        archive: archiveSummary(unknown),
        lastError: unknown.release_error ?? reason,
        recovery: releaseUnknownRecovery(dispatchId)
      }
    }
  } catch (error) {
    const closeError = classifyWorkerTerminalCloseError(error)
    const reason = closeError.reason
    // After certified exit, absent close targets mean success; other failures retain recovery intent.
    if (!(closeError.alreadyGone && observation.status === 'exited')) {
      const current = db.getWorkerTerminalResource(resource.id)
      if (!current || !holdsReleaseIntent(current, dispatchId)) {
        // A Keep open won during the close: no intent of this release is left to retry. A fresh
        // request that joined since (Allow Auto-Close, then release) still holds one, and retries.
        return receiptForUnchangedRelease(dispatchId, current)
      }
      if (closeError.transient) {
        // Durable intent exists; the owning endpoint is temporarily unreachable. Recovery retries.
        return {
          dispatchId,
          state: 'release_pending',
          processAction: 'none',
          archive: archiveSummary(current),
          lastError: reason,
          recovery:
            'The owning endpoint is temporarily unavailable; recovery will retry this release after reconnect without another coordinator decision.'
        }
      }
      const unknown = db.markWorkerTerminalReleaseUnknown(resource.id, reason, dispatchId)
      if (!unknownWriteApplied(unknown, dispatchId)) {
        return receiptForUnchangedRelease(dispatchId, unknown)
      }
      return {
        dispatchId,
        state: 'release_unknown',
        processAction: 'none',
        archive: archiveSummary(unknown),
        lastError: unknown.release_error ?? reason,
        recovery: releaseUnknownRecovery(dispatchId)
      }
    }
  }
  const closed =
    observation.status === 'exited' ? 'closed_exited_terminal' : 'closed_agent_terminal'
  const released = db.settleWorkerTerminalRelease(resource.id, dispatchId)
  if (released.owner_dispatch_id !== dispatchId || released.release_state !== 'released') {
    // A Keep open that won during the close, or another custody: no transition here, so nothing to announce.
    return receiptForUnchangedRelease(dispatchId, released, closed)
  }
  runtime.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
  return { dispatchId, state: 'released', processAction: closed, archive: archiveSummary(released) }
}
