import { requireRunningStructuredWorker } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { WorkerTerminalReleaseRuntime } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { stopStructuredWorker } from '../../structured-workers/orchestration-structured-worker-lifecycle'
import type { StructuredWorkerIdentity } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  archiveSummary,
  receiptForUnchangedRelease,
  unknownWriteApplied
} from './worker-terminal-resource-presentation'
import type { WorkerReleaseReceipt } from './worker-release-completion'
import { releaseUnknownRecovery } from './worker-release-unknown-recovery'
import { sleepChatWorkerForRelease } from './chat-worker-release-sleep'
import { classifyReleaseRow } from './worker-release-admission'
import {
  classifyWorkerTerminalCloseError,
  TRANSIENT_WORKER_RELEASE_RECOVERY
} from './worker-release-close-error'
import { releaseStructuredWorkerSession } from '../../structured-workers/orchestration-structured-worker-session'
import type { StructuredAgentSessionCloseWork } from '../../../../../../native-chat/agent-session-wire/termination/structured-agent-session-close-work'

/** Use host settlement to prove structured close; unproven closes remain release_unknown. Retry with a fresh request id because replay returns the old receipt. */
export async function stopStructuredWorkerForRelease(args: {
  structured: StructuredWorkerIdentity
  dispatchId: string
  resource: WorkerTerminalResourceRow
  runtime: WorkerTerminalReleaseRuntime
  db: OrchestrationDb
  archiveSource: string | null
  archiveStatus: string | null
  admittedAttempt: number
  /** Set by this release's own lane admission, the only evidence its automatic close was attempted. */
  lane: { admitted: boolean }
}): Promise<WorkerReleaseReceipt> {
  const { structured, dispatchId, resource, runtime, db } = args
  // Only an automatic release can be refused; an explicit one keeps cutting through a hung start.
  const admitClose = resource.auto_release_at ? automaticReleaseAdmission(args) : undefined
  const slept = await sleepChatWorkerForRelease({ ...args, admitClose })
  if (slept === 'slept') {
    // Sleep's receipt proves the stop; the chat stays, so only the binding and parked mail go.
    releaseStructuredWorkerSession(structured.sessionId, runtime)
    return settleStructuredRelease(args)
  }
  // Once Sleep has judged the admission, it is spent: a close now would skip the turn check.
  const stop =
    slept === 'not_applicable'
      ? await stopStructuredWorker(structured, runtime, admitClose)
      : { stopped: false, closeAttempted: slept === 'unproven' }
  if (!stop.stopped) {
    // A close counts as attempted only if explicit, or if this release's own lane admitted it.
    const processAction =
      stop.closeAttempted && (!admitClose || args.lane.admitted) ? 'closed_agent_terminal' : 'none'
    // Refused in the session lane: Keep open, a new turn, a newer release, or another custody.
    const admission = classifyReleaseRow(db, dispatchId, resource.id, args.admittedAttempt, {
      requireReleasing: true,
      processAction
    })
    if (admission.kind === 'answered') {
      return admission.receipt
    }
    const unknown = db.markWorkerTerminalReleaseUnknown(
      resource.id,
      stop.reason ?? 'The structured session close was not proven.',
      dispatchId
    )
    if (!unknownWriteApplied(unknown, dispatchId)) {
      return receiptForUnchangedRelease(dispatchId, unknown)
    }
    return {
      dispatchId,
      state: 'release_unknown',
      processAction,
      archive: { source: args.archiveSource, status: args.archiveStatus },
      lastError: unknown.release_error ?? stop.reason,
      recovery: releaseUnknownRecovery(dispatchId)
    }
  }
  return settleStructuredRelease(args)
}

/** An automatic release's last word in the session lane: still this worker's row and chat, and resting. */
function automaticReleaseAdmission(args: {
  structured: StructuredWorkerIdentity
  dispatchId: string
  resource: WorkerTerminalResourceRow
  db: OrchestrationDb
  admittedAttempt: number
  lane: { admitted: boolean }
}): (work: StructuredAgentSessionCloseWork) => boolean {
  const { structured, resource, db } = args
  return (work) => {
    // A newer release (Keep open, Allow Auto-Close, a new claim) is never deferred or spent by this one.
    const admission = classifyReleaseRow(db, args.dispatchId, resource.id, args.admittedAttempt, {
      requireReleasing: true
    })
    if (admission.kind !== 'current') {
      return false
    }
    const current = db.getWorkerTerminalResource(resource.id)
    if (
      current?.owner_dispatch_id !== resource.owner_dispatch_id ||
      current.terminal_handle !== structured.handle ||
      current.pane_key !== structured.paneKey ||
      current.process_incarnation !== structured.processIncarnation
    ) {
      return false
    }
    const sameSubject = (() => {
      try {
        return requireRunningStructuredWorker(structured).sessionId === work.sessionId
      } catch {
        return false
      }
    })()
    const admitted = db.admitWorkerChatReleaseClose(
      resource.id,
      () => !sameSubject || work.state !== 'idle',
      !sameSubject || work.state === 'unknown'
    )
    args.lane.admitted ||= sameSubject && admitted
    return sameSubject && admitted
  }
}

/**
 * A rejected Sleep or stop is no exit evidence, so it never settles. Only this release's own committed
 * row, at its revision, may be marked unknown; anything newer is answered from the row as it is.
 */
export function answerStructuredReleaseRejection(args: {
  db: OrchestrationDb
  dispatchId: string
  resource: WorkerTerminalResourceRow
  admittedAttempt: number
  lane: { admitted: boolean }
  error: unknown
}): WorkerReleaseReceipt {
  const { db, dispatchId, resource } = args
  const processAction = args.lane.admitted ? 'closed_agent_terminal' : 'none'
  const admission = classifyReleaseRow(db, dispatchId, resource.id, args.admittedAttempt, {
    requireReleasing: true,
    processAction
  })
  if (admission.kind === 'answered') {
    return admission.receipt
  }
  const { reason, transient } = classifyWorkerTerminalCloseError(args.error)
  if (transient) {
    return {
      dispatchId,
      state: 'release_pending',
      processAction,
      archive: archiveSummary(admission.row),
      lastError: reason,
      recovery: TRANSIENT_WORKER_RELEASE_RECOVERY
    }
  }
  const unknown = db.markWorkerTerminalReleaseUnknown(resource.id, reason, dispatchId)
  return {
    dispatchId,
    state: 'release_unknown',
    processAction,
    archive: archiveSummary(unknown),
    lastError: unknown.release_error ?? reason,
    recovery: releaseUnknownRecovery(dispatchId)
  }
}

function settleStructuredRelease(args: {
  dispatchId: string
  resource: WorkerTerminalResourceRow
  runtime: WorkerTerminalReleaseRuntime
  db: OrchestrationDb
}): WorkerReleaseReceipt {
  const { dispatchId, resource, runtime, db } = args
  const settled = db.settleWorkerTerminalRelease(resource.id, dispatchId)
  if (settled.owner_dispatch_id !== dispatchId || settled.release_state !== 'released') {
    return receiptForUnchangedRelease(dispatchId, settled, 'closed_agent_terminal')
  }
  runtime.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
  return {
    dispatchId,
    state: 'released',
    processAction: 'closed_agent_terminal',
    archive: archiveSummary(settled)
  }
}
