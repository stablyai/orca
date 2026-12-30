import type {
  RuntimeTerminalInteractiveWait,
  RuntimeTerminalShow
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { WorkerObservationRuntime } from '../terminal-authority/release/worker-terminal-release-runtime'
import { OrchestrationError } from '../orchestration-error'
import { parseWorkerTerminalHostScope } from '../../../../shared/orchestration/workers/worker-terminal-host-scope'
import type { RemoteDispatchAttachmentRow } from '../db/orchestration-records'
import { orchestrationTimestampToMs } from '../../rpc/methods/orchestration/worker/output/worker-output'

export function requireHomeAttachment(
  runtime: WorkerObservationRuntime,
  dispatchId: string,
  callerFingerprint: string | undefined
): RemoteDispatchAttachmentRow {
  const attachment = runtime.parts.orchestration
    .getOrchestrationDb()
    .remoteAttachments.getRemoteDispatchAttachment(dispatchId)
  if (!attachment || attachment.home_peer_fingerprint !== callerFingerprint) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Remote Dispatch ${dispatchId} was not found for this Run home.`
    )
  }
  return attachment
}

export async function inspectRemoteAttachment(
  runtime: WorkerObservationRuntime,
  dispatchId: string
): Promise<{
  terminal: RuntimeTerminalShow | null
  exact: boolean
  status: 'unattached' | 'missing' | 'identity_changed' | 'live' | 'exited' | 'unverifiable'
  /** Set with `unverifiable`; names what we lost contact with. */
  reason?: string
  /** Set only on a proven-exact attachment parked on a prompt that needs a human. */
  agentWait?: RuntimeTerminalInteractiveWait | null
  /** The durable or incarnation-reminted live handle; null means none resolved. */
  terminalHandle: string | null
}> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const attachment = db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
  if (!attachment?.terminal_handle) {
    return { terminal: null, exact: false, status: 'unattached', terminalHandle: null }
  }
  let effectiveHandle = attachment.terminal_handle
  let terminal = await runtime.parts.queries.showTerminal(effectiveHandle).catch(() => null)
  if (!terminal) {
    // Remint by exact incarnation after durable-handle loss so show/read/stop/release reach the live process.
    const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
    const reminted =
      resource?.process_incarnation && resource.host_scope
        ? runtime.parts.records.resolveTerminalHandleByProcessIncarnation(
            resource.process_incarnation,
            resource.host_scope
          )
        : null
    if (reminted) {
      const remintedTerminal = await runtime.parts.queries.showTerminal(reminted).catch(() => null)
      if (remintedTerminal) {
        effectiveHandle = reminted
        terminal = remintedTerminal
      }
    }
  }
  if (!terminal) {
    return { terminal: null, exact: false, status: 'missing', terminalHandle: null }
  }
  const exact = db.remoteAuthority.isObservedRemoteAttachmentProcessCurrent({
    dispatchId,
    paneKey: runtime.parts.records.getTerminalPaneKey(effectiveHandle),
    processIncarnation: runtime.parts.records.getTerminalProcessIncarnation(effectiveHandle)
  })
  if (!exact) {
    return { terminal, exact, status: 'identity_changed', terminalHandle: effectiveHandle }
  }
  // Transport loss clears connected on every remote PTY; only its execution host can prove exit.
  const agentWait = terminal.agentWait
  const verdict = runtime.parts.registry.getTerminalLivenessVerdict(effectiveHandle) ?? null
  if (verdict?.status === 'unverifiable') {
    return {
      terminal,
      exact,
      status: 'unverifiable',
      reason: verdict.reason,
      agentWait,
      terminalHandle: effectiveHandle
    }
  }
  if (!verdict) {
    // New local PTYs lack register verdicts until inventory arrives; host-owned connected state can prove life.
    // Disconnected or SSH-scoped contact still proves neither life nor exit.
    const currentHostScope =
      runtime.parts.orchestration.getOrchestrationDispatchAuthority(effectiveHandle)?.hostScope
    const persistedHostScope = parseWorkerTerminalHostScope(
      db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.host_scope ?? null
    )
    const provenLocal =
      currentHostScope !== undefined &&
      currentHostScope.kind !== 'ssh' &&
      persistedHostScope?.kind !== 'ssh'
    if (provenLocal && terminal.connected !== false) {
      return { terminal, exact, status: 'live', agentWait, terminalHandle: effectiveHandle }
    }
    return {
      terminal,
      exact,
      status: 'unverifiable',
      reason: 'missing_liveness_verdict',
      agentWait,
      terminalHandle: effectiveHandle
    }
  }
  if (verdict.status === 'exited') {
    return { terminal, exact, status: 'exited', agentWait, terminalHandle: effectiveHandle }
  }
  return { terminal, exact, status: 'live', agentWait, terminalHandle: effectiveHandle }
}

/** The fleet and show verdict: the terminal's, upgraded to `exited` only on this host's proof. */
export async function observeRemoteAttachmentLiveness(
  runtime: WorkerObservationRuntime,
  dispatchId: string
): Promise<Awaited<ReturnType<typeof inspectRemoteAttachment>>> {
  const observation = await inspectRemoteAttachment(runtime, dispatchId)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const attachment = db.remoteAttachments.getRemoteDispatchAttachment(dispatchId)
  const incarnation = attachment?.process_incarnation
  if (!attachment?.terminal_handle || !incarnation) {
    return observation
  }
  if (
    (observation.status === 'missing' || observation.status === 'identity_changed') &&
    // Legacy runtimeId:ptyId:generation fences never match the process table, so absence proves nothing.
    !incarnation.startsWith(`${attachment.runtime_epoch}:`)
  ) {
    // After reboot, process-table absence proves the PTY and handle are gone.
    const liveness = await runtime.parts.ptyHost
      .inspectTerminalProcessIncarnationLiveness(
        incarnation,
        db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.host_scope ?? null
      )
      .catch(() => 'unverifiable' as const)
    return liveness === 'exited'
      ? { terminal: null, exact: true, status: 'exited', terminalHandle: null }
      : observation
  }
  if (observation.status !== 'live') {
    return observation
  }
  // PTY shells outlive killed agents; accept only hook-proven exits after this dispatch attached.
  const agent = await runtime.parts.agents
    .checkTerminalAgentPresence(
      observation.terminalHandle ?? attachment.terminal_handle,
      // Why not rounded up: attach forgets earlier exits, so one in the creation second is the worker's.
      orchestrationTimestampToMs(attachment.created_at)
    )
    .catch(() => 'unverifiable' as const)
  return agent === 'exited' ? { ...observation, status: 'exited', agentWait: null } : observation
}
