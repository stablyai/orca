import {
  requireRunningStructuredWorker,
  resolveStructuredWorkerIdentity,
  structuredSessionCloseSettled
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { WorkerTerminalReleaseRuntime } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { stopStructuredWorker } from '../../structured-workers/orchestration-structured-worker-lifecycle'
import {
  structuredWorkerProcessIncarnation,
  type StructuredWorkerIdentity
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { structuredWorkerSessionForgotten } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-session-forgotten'
import {
  canReleaseWorkerWithoutOwnedTerminal,
  structuredWorkerEffectSessionId
} from '../../../../../orchestration/terminal-authority/release/terminal-less-worker-release'
import { isStructuredWorkerHandle } from '../../../../../../../shared/orchestration/workers/structured-worker-handle'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeStructuredAgentSessionChild } from '../../../../../agent-session/lifecycle/structured-agent-session-close'
import {
  archiveSummary,
  receiptForUnchangedRelease,
  unknownWriteApplied
} from './worker-terminal-resource-presentation'
import type { WorkerReleaseReceipt } from './worker-release-completion'
import { releaseUnknownRecovery } from './worker-release-unknown-recovery'
import { sleepChatWorkerForRelease } from './chat-worker-release-sleep'
import { releaseStructuredWorkerSession } from '../../structured-workers/orchestration-structured-worker-session'
import { closeWorkerBoundTerminals } from './worker-bound-terminal-close'
import type { ProviderDetachedJobs } from '../../../../../../provider-process/provider-detached-jobs'
import { readStructuredAgentSessionDetachedJobs } from '../../../../../../native-chat/agent-session-wire/termination/structured-agent-session-detached-jobs'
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
}): Promise<WorkerReleaseReceipt> {
  const { structured, dispatchId, resource, runtime, db } = args
  // Only an automatic release can be refused; an explicit one keeps cutting through a hung start.
  const admitClose = resource.auto_release_at ? automaticReleaseAdmission(args) : undefined
  // A job it left running holds the close; the restarted countdown asks again.
  if (
    admitClose &&
    (await workerDetachedJobs(structured)) !== 'none' &&
    !db.terminalAutoRelease.admitWorkerChatReleaseClose(resource.id, () => true, true)
  ) {
    return receiptForUnchangedRelease(
      dispatchId,
      db.workerTerminals.getWorkerTerminalResource(resource.id)
    )
  }
  const slept = await sleepChatWorkerForRelease({ ...args, admitClose })
  if (slept === 'slept') {
    // Sleep's receipt proves the stop; the chat stays, so only the binding and parked mail go.
    releaseStructuredWorkerSession(structured.sessionId, runtime.parts.mail)
    return settleStructuredRelease(args)
  }
  // Once Sleep has judged the admission, it is spent: a close now would skip the turn check.
  const stop =
    slept === 'not_applicable'
      ? await stopStructuredWorker(structured, runtime, {
          evictedBy: 'worker-release',
          ...(admitClose ? { admitClose, closesHeldTab: true } : {})
        })
      : { stopped: false, closeAttempted: slept === 'unproven' }
  if (!stop.stopped) {
    const current = db.workerTerminals.getWorkerTerminalResource(resource.id)
    if (current?.owner_dispatch_id !== dispatchId || current.release_state !== 'releasing') {
      // Refused in the session lane: Keep open, a new turn, a fall back to manual release, or another custody.
      return receiptForUnchangedRelease(dispatchId, current)
    }
    const unknown = db.terminalArchives.markWorkerTerminalReleaseUnknown(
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
      processAction: stop.closeAttempted ? 'closed_agent_terminal' : 'none',
      archive: { source: args.archiveSource, status: args.archiveStatus },
      lastError: unknown.release_error ?? stop.reason,
      recovery: releaseUnknownRecovery(dispatchId)
    }
  }
  return settleStructuredRelease(args)
}

/** Read on the session running the worker now, which a cleared context may have replaced. */
async function workerDetachedJobs(worker: StructuredWorkerIdentity): Promise<ProviderDetachedJobs> {
  let sessionId: string
  try {
    sessionId = requireRunningStructuredWorker(worker).sessionId
  } catch {
    return 'none'
  }
  const host = getStructuredAgentSessionHost()
  return host ? readStructuredAgentSessionDetachedJobs(host.deps, sessionId) : 'none'
}

/** An automatic release's last word in the session lane: still this worker's row and chat, and resting. */
function automaticReleaseAdmission(args: {
  structured: StructuredWorkerIdentity
  resource: WorkerTerminalResourceRow
  db: OrchestrationDb
}): (work: StructuredAgentSessionCloseWork) => boolean {
  const { structured, resource, db } = args
  return (work) => {
    const current = db.workerTerminals.getWorkerTerminalResource(resource.id)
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
    const admitted = db.terminalAutoRelease.admitWorkerChatReleaseClose(
      resource.id,
      () => !sameSubject || work.state !== 'idle',
      !sameSubject || work.state === 'unknown'
    )
    return sameSubject && admitted
  }
}

function settleStructuredRelease(args: {
  dispatchId: string
  resource: WorkerTerminalResourceRow
  runtime: WorkerTerminalReleaseRuntime
  db: OrchestrationDb
}): WorkerReleaseReceipt {
  const { dispatchId, resource, runtime, db } = args
  const settled = db.terminalArchives.settleWorkerTerminalRelease(resource.id, dispatchId)
  if (settled.owner_dispatch_id !== dispatchId || settled.release_state !== 'released') {
    return receiptForUnchangedRelease(dispatchId, settled, 'closed_agent_terminal')
  }
  runtime.parts.mail.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
  return {
    dispatchId,
    state: 'released',
    processAction: 'closed_agent_terminal',
    archive: archiveSummary(settled)
  }
}

/** Confirms or closes a failed pre-handover chat worker's structured session before releasing it. */
export async function releaseFailedPreHandoverStructuredWorker(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  dispatchId: string
}): Promise<WorkerReleaseReceipt | null> {
  const { runtime, db, dispatchId } = args
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (
    !dispatch ||
    !worker ||
    worker.stage === 'released' ||
    !isStructuredWorkerHandle(worker.agent_terminal_handle) ||
    !canReleaseWorkerWithoutOwnedTerminal(dispatch, worker, { structuredSessionClosed: true })
  ) {
    return null
  }
  const sessionId =
    structuredWorkerEffectSessionId(worker.effects, worker.agent_terminal_handle) ??
    resolveStructuredWorkerIdentity(worker.agent_terminal_handle, db)?.sessionId ??
    null
  if (!sessionId) {
    return null
  }
  const retainUnproven = (lastError: string): WorkerReleaseReceipt => ({
    dispatchId,
    state: 'retained',
    reason: 'identity_unproven',
    processAction: 'none',
    archive: null,
    lastError
  })
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
  if (!getStructuredAgentSessionHost()) {
    return retainUnproven(
      'The structured agent-session host is not installed; no session was closed.'
    )
  }
  const alreadyClosed =
    structuredSessionCloseSettled(sessionId) ||
    (await structuredWorkerSessionForgotten(structuredWorkerProcessIncarnation(sessionId)))
  if (!alreadyClosed) {
    const outcome = await closeStructuredAgentSessionChild(sessionId, {
      evictedBy: 'worker-release',
      runtime
    })
    const closed = outcome.stopped || (outcome.whenStartEnds ? await outcome.whenStartEnds : false)
    if (!closed) {
      return retainUnproven(outcome.reason ?? 'The structured worker session could not be closed.')
    }
  }
  releaseStructuredWorkerSession(sessionId, runtime.parts.mail)
  const requested = db.terminalReleases.requestWorkerTerminalRelease(dispatchId, {
    structuredSessionClosed: true
  })
  if (requested.disposition === 'released' || requested.disposition === 'already_released') {
    if (!requested.resource) {
      await closeWorkerBoundTerminals(runtime, db, dispatchId)
    }
    if (requested.disposition === 'released') {
      runtime.parts.mail.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
    }
    return {
      dispatchId,
      state: requested.disposition,
      processAction: 'none',
      archive: archiveSummary(requested.resource)
    }
  }
  return {
    dispatchId,
    state: 'retained',
    reason: requested.disposition === 'retained' ? requested.reason : 'identity_unproven',
    processAction: 'none',
    archive: archiveSummary(requested.resource)
  }
}
