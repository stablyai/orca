import { describeUnconfirmedAgentStop } from '#shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { errorMessage } from '#shared/errors/error-message'
import type { RemoteDispatchAttachmentRow } from '../db/orchestration-records'
import type {
  WorkerTerminalArchiveRow,
  WorkerTerminalResourceRow
} from '../terminal-authority/release/worker-terminal-ownership'
import {
  captureWorkerOutputReference,
  releaseCommitFieldsForCapturedArchive,
  releaseCommitFieldsForStoredArchive,
  summarizeWorkerOutputArchive
} from '../workers/archives/worker-output-archive'
import type { WorkerTerminalReleaseRuntime } from '../terminal-authority/release/worker-terminal-release-runtime'
import { readRemoteAttachmentOutputIfAvailable } from './remote-attachment-archive-read'
import { WorkerTerminalReleaseSingleFlight } from '../../rpc/methods/orchestration/worker/release/worker-terminal-release-single-flight'
import { yieldAutoReleaseToWorkingAgent } from '../terminal-authority/release/worker-terminal-auto-release-working-yield'
import {
  archiveSummary,
  retainedReason
} from '../../rpc/methods/orchestration/worker/release/worker-terminal-resource-presentation'
import type { WorkerReleaseReceipt } from '../../rpc/methods/orchestration/worker/release/worker-release-completion'
import { releaseUnknownRecovery } from '../../rpc/methods/orchestration/worker/release/worker-release-unknown-recovery'
import { orchestrationTimestampToMs } from '../../rpc/methods/orchestration/worker/output/worker-output'
import {
  closeStoppedWorkerTerminals,
  closeWorkerBoundTerminals
} from '../../rpc/methods/orchestration/worker/release/worker-bound-terminal-close'
import type { inspectRemoteAttachment } from './federation-attachment-observation'
import {
  classifyWorkerTerminalCloseError,
  TRANSIENT_WORKER_RELEASE_RECOVERY
} from '../../rpc/methods/orchestration/worker/release/worker-release-close-error'
import {
  projectArchivedOutputLiveness,
  remoteAttachmentLeaseIsCurrent,
  resolveRetainedRemoteAttachmentRelease,
  settleProvenExitedRemoteAttachmentRelease,
  trySettleHomeSettledExitedRemoteAttachment
} from './remote-attachment-proven-exit-release'

type RemoteAttachmentReleaseArgs = {
  runtime: WorkerTerminalReleaseRuntime
  attachment: RemoteDispatchAttachmentRow
  observation: Awaited<ReturnType<typeof inspectRemoteAttachment>>
  mode?: 'interactive' | 'recovery'
  homeSettledState?: 'abandoned' | 'stopped'
}

type RemoteReleaseReceipt = WorkerReleaseReceipt & { output?: unknown }

const remoteReleases = new WorkerTerminalReleaseSingleFlight<RemoteReleaseReceipt>()

/** Each caller records its own request first, so a release joining the host timer's close still clears the deadline. */
export async function releaseRemoteAttachment(
  args: RemoteAttachmentReleaseArgs
): Promise<RemoteReleaseReceipt> {
  const requested = await requestRemoteAttachmentRelease(args)
  if ('state' in requested) {
    return requested
  }
  return remoteReleases.run(args.runtime, args.attachment.dispatch_id, args.mode, () =>
    completeRemoteAttachmentRelease(args, requested.resource, requested.storedArchive)
  )
}

async function requestRemoteAttachmentRelease(
  args: RemoteAttachmentReleaseArgs
): Promise<
  | RemoteReleaseReceipt
  | { resource: WorkerTerminalResourceRow; storedArchive: WorkerTerminalArchiveRow | null }
> {
  const { runtime, attachment } = args
  const { dispatch_id: dispatchId } = attachment
  const db = runtime.parts.orchestration.getOrchestrationDb()
  let storedArchive
  try {
    storedArchive = db.terminalArchives.getWorkerTerminalArchive(dispatchId)
  } catch (error) {
    return {
      dispatchId,
      state: 'retained',
      processAction: 'none',
      archive: null,
      lastError: errorMessage(error)
    }
  }
  if (attachment.stage === 'released') {
    // Finishes a bound-terminal cleanup an earlier release call left undone.
    await closeStoppedWorkerTerminals(runtime, db, dispatchId)
    const archived = await readRemoteAttachmentOutputIfAvailable({
      runtime,
      attachment,
      liveness: 'exited'
    })
    return {
      dispatchId,
      state: 'already_released',
      processAction: 'none',
      archive: storedArchive ? summarizeWorkerOutputArchive(storedArchive) : null,
      ...(archived ? { output: archived } : {})
    }
  }
  if (args.mode !== 'recovery' && args.homeSettledState) {
    const settledExited = await trySettleHomeSettledExitedRemoteAttachment({
      runtime,
      attachment,
      homeSettledState: args.homeSettledState
    })
    if (settledExited) {
      return settledExited
    }
  }
  const requested = db.remoteReleases.requestRemoteAttachmentTerminalRelease(dispatchId, args.mode)
  if (requested.disposition === 'released' || requested.disposition === 'already_released') {
    if (!requested.resource) {
      await closeWorkerBoundTerminals(runtime, db, dispatchId)
    }
    return {
      dispatchId,
      state: requested.disposition,
      processAction: 'none',
      archive: requested.resource
        ? archiveSummary(requested.resource)
        : storedArchive
          ? summarizeWorkerOutputArchive(storedArchive)
          : null
    }
  }
  if (requested.disposition === 'retained') {
    return resolveRetainedRemoteAttachmentRelease({
      runtime,
      attachment,
      mode: args.mode,
      resource: requested.resource,
      reason: requested.reason,
      attempt: requested.attempt
    })
  }
  return { resource: requested.resource, storedArchive: storedArchive ?? null }
}

async function completeRemoteAttachmentRelease(
  args: RemoteAttachmentReleaseArgs,
  resource: WorkerTerminalResourceRow,
  storedArchive: WorkerTerminalArchiveRow | null
): Promise<RemoteReleaseReceipt> {
  const { runtime, attachment, observation } = args
  const { dispatch_id: dispatchId } = attachment
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { terminalArchives: archives } = db
  if (!observation.exact || !observation.terminal) {
    if (args.mode !== 'recovery') {
      const settledExited = await settleProvenExitedRemoteAttachmentRelease({
        runtime,
        attachment,
        resource
      })
      if (settledExited) {
        return settledExited
      }
    }
    if (
      args.mode === 'recovery' &&
      (observation.status === 'missing' || observation.status === 'unattached')
    ) {
      return {
        dispatchId,
        state: 'release_pending',
        processAction: 'none',
        archive: archiveSummary(resource),
        recovery:
          'The recorded terminal has not been rediscovered yet; recovery will retry after the next terminal inventory.'
      }
    }
    const retained = archives.revertWorkerTerminalReleaseToRetained(
      resource.id,
      'identity_unproven'
    )
    const output = storedArchive
      ? await readRemoteAttachmentOutputIfAvailable({
          runtime,
          attachment,
          liveness: observation.status === 'exited' ? 'exited' : 'unverifiable'
        })
      : null
    return {
      dispatchId,
      state: 'retained',
      reason: 'identity_unproven',
      processAction: 'none',
      lastError: `The execution host reports ${observation.status}; no terminal was closed.`,
      archive: archiveSummary(retained),
      ...(output ? { output } : {})
    }
  }
  if (!remoteAttachmentLeaseIsCurrent(runtime, attachment, observation, resource)) {
    const retained = archives.revertWorkerTerminalReleaseToRetained(
      resource.id,
      'identity_unproven'
    )
    return {
      dispatchId,
      state: 'retained',
      reason: retainedReason(retained),
      processAction: 'none',
      archive: archiveSummary(retained)
    }
  }
  const liveHandle = observation.terminalHandle ?? observation.terminal.handle
  const liveness =
    observation.status === 'unverifiable'
      ? 'unverifiable'
      : observation.status === 'exited'
        ? 'exited'
        : 'live'
  let committed
  let output
  try {
    const archive = storedArchive
      ? releaseCommitFieldsForStoredArchive(storedArchive)
      : releaseCommitFieldsForCapturedArchive(
          captureWorkerOutputReference({
            workers: runtime.parts.workers,
            terminalHandle: liveHandle,
            attachedAtMs: orchestrationTimestampToMs(attachment.created_at)
          })
        )
    // Publish the archive only if the request still stands; a retain during capture keeps live output readable.
    committed = archives.commitWorkerTerminalArchiveForRelease({
      dispatchId,
      resourceId: resource.id,
      ...archive
    })
    if (isStillReleasing(committed)) {
      // A worker with no readable original still releases; its receipt carries no output.
      output = await readRemoteAttachmentOutputIfAvailable({ runtime, attachment, liveness })
    }
  } catch (error) {
    const retained = archives.revertWorkerTerminalReleaseToRetained(
      resource.id,
      'identity_unproven'
    )
    return {
      dispatchId,
      state: 'retained',
      reason: 'identity_unproven',
      processAction: 'none',
      archive: archiveSummary(retained),
      lastError: errorMessage(error)
    }
  }
  // Decide on the current row: a release that joined during the archive read may have cleared the deadline.
  const current = db.workerTerminals.getWorkerTerminalResource(resource.id) ?? committed
  const releasing = !isStillReleasing(current)
    ? current
    : !remoteAttachmentLeaseIsCurrent(runtime, attachment, observation, current)
      ? archives.revertWorkerTerminalReleaseToRetained(resource.id, 'identity_unproven')
      : yieldAutoReleaseToWorkingAgent(runtime, current)
  if (!isStillReleasing(releasing)) {
    return {
      dispatchId,
      state: 'retained',
      reason: retainedReason(releasing),
      processAction: 'none',
      archive: archiveSummary(releasing)
    }
  }
  // Close the exited worker's remaining record/tab before reporting closed_exited_terminal, as local release does.
  try {
    const close = await runtime.parts.tabClose.closeTerminal(liveHandle)
    // A host-certified exit survives a no-op kill; other state surviving close remains uncertain.
    if (!close.ptyKilled && observation.status !== 'exited') {
      const reason = describeUnconfirmedAgentStop(close)
      return {
        dispatchId,
        state: 'release_unknown',
        processAction: 'closed_agent_terminal',
        lastError: reason,
        recovery: releaseUnknownRecovery(dispatchId),
        archive: archiveSummary(archives.markWorkerTerminalReleaseUnknown(resource.id, reason)),
        ...(output
          ? {
              output: projectArchivedOutputLiveness(
                output,
                close.ptyStopVerdict === 'live' ? 'live' : 'unverifiable'
              )
            }
          : {})
      }
    }
  } catch (error) {
    const closeError = classifyWorkerTerminalCloseError(error)
    // After certified exit, nothing-left-to-close is success; release_unknown would wedge retries on a stale handle.
    if (!(closeError.alreadyGone && observation.status === 'exited')) {
      return {
        dispatchId,
        state: closeError.transient ? 'release_pending' : 'release_unknown',
        processAction: 'none',
        lastError: closeError.reason,
        recovery: closeError.transient
          ? TRANSIENT_WORKER_RELEASE_RECOVERY
          : releaseUnknownRecovery(dispatchId),
        archive: archiveSummary(
          closeError.transient
            ? releasing
            : archives.markWorkerTerminalReleaseUnknown(resource.id, closeError.reason)
        ),
        ...(output ? { output: projectArchivedOutputLiveness(output, 'unverifiable') } : {})
      }
    }
  }
  const released = archives.settleWorkerTerminalRelease(resource.id)
  db.remoteAttachments.recordRemoteAttachmentStage({ dispatchId, stage: 'released' })
  await closeWorkerBoundTerminals(runtime, db, resource.origin_dispatch_id)
  return {
    dispatchId,
    state: 'released',
    processAction:
      observation.status === 'exited' ? 'closed_exited_terminal' : 'closed_agent_terminal',
    archive: archiveSummary(released),
    ...(output ? { output: projectArchivedOutputLiveness(output, 'exited') } : {})
  }
}

function isStillReleasing(resource: WorkerTerminalResourceRow): boolean {
  return resource.ownership_state === 'owned' && resource.release_state === 'releasing'
}
