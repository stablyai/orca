import type { RemoteDispatchAttachmentRow } from '../db/orchestration-records'
import type {
  BoundTerminalCloseRuntime,
  WorkerObservationRuntime
} from '../terminal-authority/release/worker-terminal-release-runtime'
import {
  decideWorkerTerminalRelease,
  type WorkerTerminalResourceRow,
  type WorkerTerminalRetainedReason
} from '../terminal-authority/release/worker-terminal-ownership'
import { isMintedPtyIncarnation } from '../terminal-authority/release/worker-terminal-process-liveness'
import {
  deriveWorkerOutputReferenceFromSavedState,
  releaseCommitFieldsForCapturedArchive
} from '../workers/archives/worker-output-archive'
import { readWorkerTerminalReleaseAttempt } from '../db/worker-terminal/worker-terminal-release-attempt'
import { observeRemoteAttachmentLiveness } from './federation-attachment-observation'
import { readRemoteAttachmentOutputIfAvailable } from './remote-attachment-archive-read'
import { archiveSummary } from '../../rpc/methods/orchestration/worker/release/worker-terminal-resource-presentation'
import { readRetainedWorkerReleaseState } from '../../rpc/methods/orchestration/worker/release/worker-release-proven-exit'
import { closeWorkerBoundTerminals } from '../../rpc/methods/orchestration/worker/release/worker-bound-terminal-close'
import type { WorkerReleaseReceipt } from '../../rpc/methods/orchestration/worker/release/worker-release-completion'

type RemoteReleaseReceipt = WorkerReleaseReceipt & { output?: unknown }

/** Settle a remote attachment whose exact process is proven gone after host restart or exit (#49602). */
export async function settleProvenExitedRemoteAttachmentRelease(args: {
  runtime: WorkerObservationRuntime & BoundTerminalCloseRuntime
  attachment: RemoteDispatchAttachmentRow
  resource: WorkerTerminalResourceRow | null
  expectedAttempt?: number
  settleActiveAttachmentTo?: 'abandoned' | 'stopped'
}): Promise<RemoteReleaseReceipt | null> {
  const { runtime, attachment, resource } = args
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const dispatchId = attachment.dispatch_id
  if (resource) {
    const incarnation = resource.process_incarnation
    if (
      resource.owner_dispatch_id !== dispatchId ||
      !incarnation ||
      !isMintedPtyIncarnation(incarnation) ||
      decideWorkerTerminalRelease(resource).action !== 'proceed'
    ) {
      return null
    }
    const liveness = await runtime.parts.ptyHost
      .inspectTerminalProcessIncarnationLiveness(incarnation, resource.host_scope)
      .catch(() => 'unverifiable' as const)
    if (liveness !== 'exited') {
      return null
    }
    const settled = db.remoteReleases.settleDeadRemoteAttachmentTerminalRelease({
      dispatchId,
      resourceId: resource.id,
      processIncarnation: incarnation,
      settleActiveAttachmentTo: args.settleActiveAttachmentTo,
      expected:
        args.expectedAttempt === undefined
          ? resource
          : { ...resource, releaseAttempt: args.expectedAttempt },
      output: (current) =>
        releaseCommitFieldsForCapturedArchive(
          deriveWorkerOutputReferenceFromSavedState({ resource: current })
        )
    })
    if (settled.disposition === 'retained') {
      return null
    }
    if (settled.resource) {
      await closeWorkerBoundTerminals(runtime, db, settled.resource.origin_dispatch_id)
    }
    const output = await readRemoteAttachmentOutputIfAvailable({
      runtime,
      attachment: db.remoteAttachments.getRemoteDispatchAttachment(dispatchId) ?? attachment,
      liveness: 'exited'
    })
    return {
      dispatchId,
      state: settled.disposition,
      processAction: 'none',
      archive: archiveSummary(settled.resource),
      ...(output ? { output } : {})
    }
  }
  if (
    !args.settleActiveAttachmentTo ||
    !attachment.process_incarnation ||
    !isMintedPtyIncarnation(attachment.process_incarnation)
  ) {
    return null
  }
  const liveness = await observeRemoteAttachmentLiveness(runtime, dispatchId)
  // Require terminal === null so an agent exit hook inside a still-live PTY shell cannot skip close.
  if (liveness.terminal !== null || !liveness.exact || liveness.status !== 'exited') {
    return null
  }
  const settled = db.remoteReleases.settleDeadRemoteAttachmentTerminalRelease({
    dispatchId,
    resourceId: null,
    processIncarnation: attachment.process_incarnation,
    settleActiveAttachmentTo: args.settleActiveAttachmentTo
  })
  if (settled.disposition === 'retained') {
    return null
  }
  await closeWorkerBoundTerminals(runtime, db, dispatchId)
  return {
    dispatchId,
    state: settled.disposition,
    processAction: 'none',
    archive: null
  }
}

/** Attempt proven-exit release on an active/stop_unknown attachment when Home already settled it. */
export async function trySettleHomeSettledExitedRemoteAttachment(args: {
  runtime: WorkerObservationRuntime & BoundTerminalCloseRuntime
  attachment: RemoteDispatchAttachmentRow
  homeSettledState: 'abandoned' | 'stopped'
}): Promise<RemoteReleaseReceipt | null> {
  const { runtime, attachment, homeSettledState } = args
  if (attachment.state !== 'ready' && attachment.state !== 'stop_unknown') {
    return null
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const resource =
    db.workerTerminals.getWorkerTerminalResourceByOwner(attachment.dispatch_id) ?? null
  const expectedAttempt = resource ? readWorkerTerminalReleaseAttempt(db, resource.id) : undefined
  return settleProvenExitedRemoteAttachmentRelease({
    runtime,
    attachment,
    resource,
    expectedAttempt,
    settleActiveAttachmentTo: homeSettledState
  })
}

/** Re-read retained receipt after a proven-exit check did not settle (keep-open/transfer/release may have landed). */
export function buildRetainedRemoteReleaseReceipt(args: {
  runtime: WorkerObservationRuntime
  dispatchId: string
  resource: WorkerTerminalResourceRow
  seenReason: WorkerTerminalRetainedReason
  seenAttempt?: number
}): RemoteReleaseReceipt {
  const current = readRetainedWorkerReleaseState(
    args.runtime.parts.orchestration.getOrchestrationDb(),
    args.dispatchId,
    args.resource,
    args.seenReason,
    args.seenAttempt
  )
  if (current.disposition === 'already_released') {
    return {
      dispatchId: args.dispatchId,
      state: 'already_released',
      processAction: 'none',
      archive: archiveSummary(current.resource)
    }
  }
  return {
    dispatchId: args.dispatchId,
    state: 'retained',
    reason: current.reason,
    processAction: 'none',
    archive: archiveSummary(current.resource)
  }
}

export async function resolveRetainedRemoteAttachmentRelease(args: {
  runtime: WorkerObservationRuntime & BoundTerminalCloseRuntime
  attachment: RemoteDispatchAttachmentRow
  mode?: 'interactive' | 'recovery'
  resource: WorkerTerminalResourceRow | null
  reason: WorkerTerminalRetainedReason
  attempt?: number
}): Promise<RemoteReleaseReceipt> {
  if (
    args.mode !== 'recovery' &&
    args.resource &&
    args.resource.owner_dispatch_id === args.attachment.dispatch_id
  ) {
    const settledExited = await settleProvenExitedRemoteAttachmentRelease({
      runtime: args.runtime,
      attachment: args.attachment,
      resource: args.resource,
      expectedAttempt: args.attempt
    })
    if (settledExited) {
      return settledExited
    }
    return buildRetainedRemoteReleaseReceipt({
      runtime: args.runtime,
      dispatchId: args.attachment.dispatch_id,
      resource: args.resource,
      seenReason: args.reason,
      seenAttempt: args.attempt
    })
  }
  return {
    dispatchId: args.attachment.dispatch_id,
    state: 'retained',
    reason: args.reason,
    processAction: 'none',
    archive: archiveSummary(args.resource)
  }
}

export function remoteAttachmentLeaseIsCurrent(
  runtime: WorkerObservationRuntime,
  attachment: RemoteDispatchAttachmentRow,
  observation: {
    exact: boolean
    terminal: { handle: string } | null
    terminalHandle?: string | null
  },
  resource: WorkerTerminalResourceRow
): boolean {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  // Probe the live reminted handle; compare durable attachment/resource handles only for stored identity.
  const liveTerminalHandle = observation.terminalHandle ?? observation.terminal?.handle ?? null
  if (!observation.exact || !liveTerminalHandle) {
    return false
  }
  const authority =
    runtime.parts.orchestration.getOrchestrationDispatchAuthority(liveTerminalHandle)
  // Exited PTYs keep identity/host evidence but cannot mint launch authority.
  return Boolean(
    attachment.terminal_handle === resource.terminal_handle &&
    resource.owner_dispatch_id === attachment.dispatch_id &&
    resource.ownership_state === 'owned' &&
    (authority
      ? resource.host_scope === JSON.stringify(authority.hostScope)
      : runtime.parts.registry.getTerminalLivenessVerdict(liveTerminalHandle)?.status ===
        'exited') &&
    db.remoteAuthority.isRemoteAttachmentProcessCurrent({
      dispatchId: attachment.dispatch_id,
      paneKey: runtime.parts.records.getTerminalPaneKey(liveTerminalHandle),
      processIncarnation: runtime.parts.records.getTerminalProcessIncarnation(liveTerminalHandle)
    }) &&
    !db.terminalTransfers.workerTerminalResourceHasIdentityConflict(resource.id)
  )
}

export function projectArchivedOutputLiveness<
  T extends { status: { terminal: string; liveness?: string } }
>(output: T, liveness: 'live' | 'unverifiable' | 'exited'): T {
  return {
    ...output,
    status: {
      ...output.status,
      terminal: liveness === 'live' ? 'running' : liveness === 'exited' ? 'exited' : 'unknown',
      liveness
    }
  }
}
