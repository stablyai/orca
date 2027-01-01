import { parseWorkerTerminalHostScope } from '../../../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import type { RuntimeTerminalInteractiveWait } from '../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { WorkerTerminalReleaseRuntime } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type {
  FleetModelWait,
  OrchestrationFleetWorker
} from '../../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { projectWorkerFleet } from '../fleet/worker-list-projection'
import { createSessionWorkerLivenessReader } from '../../../../../orchestration/workers/lifecycle/session-worker-liveness'
import { inspectSessionWorker } from './session-worker-observation'
import type {
  DispatchContextRow,
  FederatedDispatchRow,
  WorkerDispatchRow
} from '../../../../../orchestration/db/orchestration-records'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../../shared/workspace-layout/layout-owner-switch'
import { exposeDispatchContext } from './dispatch-context-exposure'
import { resolvePinnedFederatedServer } from '../../../../../orchestration/legacy-remote-home/pinned-federated-server'
import type { WorkerGui } from '../../../../../../../shared/orchestration/workers/worker-gui'

/** The live GUI label and navigation target of a worker's tab or chat; explicit null when unknown. */
export function workerGuiFields(
  runtime: { orchestrationSenderNames: { workerGui(dispatchId: string): WorkerGui } },
  dispatchId: string
): { guiLabel: string | null; guiTarget: WorkerGui['target'] } {
  const gui = runtime.orchestrationSenderNames.workerGui(dispatchId)
  return { guiLabel: gui.label, guiTarget: gui.target }
}

/** worker-show for a Dispatch that never got a worker row; its GUI label still comes from live tabs. */
export async function showContextOnlyWorkerWithGui(
  runtime: Parameters<typeof showContextOnlyWorker>[0] & {
    orchestrationSenderNames: { workerGui(dispatchId: string): WorkerGui }
  },
  db: OrchestrationDb,
  dispatch: DispatchContextRow
) {
  const shown = await showContextOnlyWorker(runtime, db, dispatch)
  return { ...shown, ...workerGuiFields(runtime, dispatch.id) }
}

/** Recover live handles by recorded process incarnation so stale durable handles cannot hide and leak running workers. */
export async function inspectWorkerTerminal(
  runtime: WorkerTerminalReleaseRuntime,
  db: OrchestrationDb,
  dispatchId: string
): Promise<{
  terminal: Awaited<ReturnType<WorkerTerminalReleaseRuntime['showTerminal']>> | null
  exact: boolean
  status: 'unattached' | 'missing' | 'identity_changed' | 'live' | 'exited' | 'unverifiable'
  /** Set with `unverifiable`; names what we lost contact with. */
  reason?: string
  /** Set only on a proven-exact worker parked on a prompt that needs a human. */
  agentWait?: RuntimeTerminalInteractiveWait | null
  /** Structured workers: mail reachability includes at-rest sessions that mail restarts; absent means ownership unreadable. status remains the process verdict. */
  addressable?: boolean
  /** The durable or incarnation-reminted live handle; null means none resolved. */
  terminalHandle: string | null
}> {
  const worker = db.getWorkerDispatch(dispatchId)
  const terminalHandle =
    worker?.agent_terminal_handle ?? db.getDispatchContextById(dispatchId)?.assignee_handle
  if (!terminalHandle) {
    return { terminal: null, exact: false, status: 'unattached', terminalHandle: null }
  }
  const session = await inspectSessionWorker(runtime, db, dispatchId, terminalHandle)
  if (session) {
    return session
  }
  let effectiveHandle = terminalHandle
  let terminal = await runtime.showTerminal(effectiveHandle).catch(() => null)
  if (!terminal) {
    // Remint by exact incarnation after durable-handle loss so show/release reach the live process; workerList never performs this inspection.
    const resource = db.getWorkerTerminalResourceByOwner(dispatchId)
    const reminted = resource?.process_incarnation
      ? runtime.resolveTerminalHandleByProcessIncarnation(
          resource.process_incarnation,
          resource.host_scope
        )
      : null
    if (reminted) {
      const remintedTerminal = await runtime.showTerminal(reminted).catch(() => null)
      if (remintedTerminal) {
        effectiveHandle = reminted
        terminal = remintedTerminal
      }
    }
  }
  if (!terminal) {
    // The re-mint above failed, so no live handle resolved; report the durable handle unresolved.
    return { terminal: null, exact: false, status: 'missing', terminalHandle: null }
  }
  const exact = db.isDispatchProcessCurrent({
    dispatchId,
    paneKey: runtime.getTerminalPaneKey(effectiveHandle),
    processIncarnation: runtime.getTerminalProcessIncarnation(effectiveHandle)
  })
  if (!exact) {
    return { terminal, exact, status: 'identity_changed', terminalHandle: effectiveHandle }
  }
  // Dropped relays clear connected without proving death; reuse showTerminal's host verdict and prompt scan.
  // Exact identity is required so another process's prompt cannot become this worker's blocker.
  const agentWait = terminal.agentWait
  const verdict = runtime.getTerminalLivenessVerdict?.(effectiveHandle) ?? null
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
  if (verdict?.status === 'live') {
    return { terminal, exact, status: 'live', agentWait, terminalHandle: effectiveHandle }
  }
  if (!verdict) {
    const dispatch = db.getDispatchContextById?.(dispatchId)
    const persistedHostScope = parseWorkerTerminalHostScope(dispatch?.host_scope ?? null)
    const currentHostScope = runtime.getOrchestrationDispatchAuthority?.(effectiveHandle)?.hostScope
    if (persistedHostScope?.kind === 'ssh' || currentHostScope?.kind === 'ssh') {
      return {
        terminal,
        exact,
        status: 'unverifiable',
        reason: 'missing_liveness_verdict',
        agentWait,
        terminalHandle: effectiveHandle
      }
    }
    // Switch point: main's rows carry the host's verdict; `connected` alone is the old word.
    if (ORCA_LAYOUT_OWNER_IS_MAIN && terminal.verdict === 'unverifiable') {
      return {
        terminal,
        exact,
        status: 'unverifiable',
        reason: 'missing_liveness_verdict',
        agentWait,
        terminalHandle: effectiveHandle
      }
    }
    return {
      terminal,
      exact,
      status:
        ORCA_LAYOUT_OWNER_IS_MAIN && terminal.verdict
          ? terminal.verdict
          : terminal.connected === false
            ? 'exited'
            : 'live',
      agentWait,
      terminalHandle: effectiveHandle
    }
  }
  return {
    terminal,
    exact,
    status: 'exited',
    agentWait,
    terminalHandle: effectiveHandle
  }
}

/** Emit agentWait:null only after checking the exact worker; absence means unknown. Name lost contact when liveness is unverifiable. */
export function exposeObservation(observation: Awaited<ReturnType<typeof inspectWorkerTerminal>>) {
  return {
    status: observation.status,
    exactWorker: observation.exact,
    ...(observation.reason ? { reason: observation.reason } : {}),
    ...(observation.agentWait !== undefined ? { agentWait: observation.agentWait } : {}),
    ...(observation.addressable !== undefined ? { addressable: observation.addressable } : {})
  }
}

function exposeContextOnlyWorker(dispatch: DispatchContextRow) {
  return {
    dispatchId: dispatch.id,
    runtimeEpoch: null,
    state: 'unsupervised' as const,
    // Without a worker row only context is supervised; inject paste has no durable record.
    stage: 'context_only',
    worktreeId: null,
    agentTerminalHandle: dispatch.assignee_handle,
    setupState: 'not_applicable',
    effects: [] as unknown[],
    residualResources: [] as unknown[],
    startOptions: {} as unknown,
    lastError: dispatch.last_failure,
    createdAt: dispatch.created_at,
    updatedAt: dispatch.completed_at ?? dispatch.created_at
  }
}

export async function showContextOnlyWorker(
  runtime: WorkerTerminalReleaseRuntime,
  db: OrchestrationDb,
  dispatch: DispatchContextRow
) {
  const observation = await inspectWorkerTerminal(runtime, db, dispatch.id)
  return {
    dispatch: exposeDispatchContext(dispatch),
    worker: exposeContextOnlyWorker(dispatch),
    projection: projectFleetWorker(runtime, db, dispatch.id, { forShow: true }),
    terminal: observation.exact ? observation.terminal : null,
    observation: exposeObservation(observation),
    terminalResource: null
  }
}

// Decode residual_resources once and emit only residualResources; competing raw/parsed forms obscure authority.
export function exposeWorker(worker: WorkerDispatchRow) {
  return {
    dispatchId: worker.dispatch_id,
    runtimeEpoch: worker.runtime_epoch,
    state: worker.state,
    stage: worker.stage,
    worktreeId: worker.worktree_id,
    agentTerminalHandle: worker.agent_terminal_handle,
    setupState: worker.setup_state,
    effects: JSON.parse(worker.effects) as unknown[],
    residualResources: JSON.parse(worker.residual_resources) as unknown[],
    startOptions: JSON.parse(worker.start_options) as unknown,
    lastError: worker.last_error,
    createdAt: worker.created_at,
    updatedAt: worker.updated_at
  }
}

/** Use the same agent verdict as worker-list: a live PTY does not prove its agent is live, especially when list recovery points to show. */
export function projectFleetWorkerPage(
  runtime: WorkerTerminalReleaseRuntime,
  db: OrchestrationDb,
  dispatchId: string,
  options?: { forShow?: true }
): ReturnType<typeof projectWorkerFleet> | null {
  const rows = db.listWorkerTerminalResources({ dispatchIds: [dispatchId], limit: 1 })
  if (rows.length === 0) {
    return null
  }
  const now = Date.now()
  const statuses = runtime.getOrchestrationFleetAgentStatusSnapshot()
  return projectWorkerFleet({
    rows,
    attentionFacts: db.getWorkerAttentionFactsForDispatches([dispatchId], now),
    statuses,
    limit: 1,
    now,
    includeModelWait: options?.forShow,
    observeSession: createSessionWorkerLivenessReader(db, statuses, undefined, {
      includeResumeGuidance: true,
      includeLatestActivity: options?.forShow
    })
  })
}

export function projectFleetWorker(
  runtime: WorkerTerminalReleaseRuntime,
  db: OrchestrationDb,
  dispatchId: string,
  options?: { forShow?: true }
): OrchestrationFleetWorker | null {
  return projectFleetWorkerPage(runtime, db, dispatchId, options)?.workers[0] ?? null
}

export function exposeFederatedWorkerObservation(
  observation: {
    status?: string
    exactWorker: boolean
    reason?: string
    modelWait?: FleetModelWait
  },
  projected: boolean
) {
  if (!projected) {
    return {
      status: 'unverifiable' as const,
      exactWorker: false,
      reason: 'observation_superseded'
    }
  }
  // Legacy `running` maps to live; an absent peer verdict remains unverifiable.
  return {
    ...observation,
    status: observation.status === 'running' ? 'live' : (observation.status ?? 'unverifiable')
  }
}

export async function callFederatedWorkerShow(
  runtime: WorkerTerminalReleaseRuntime,
  federated: FederatedDispatchRow
): Promise<{
  runtimeEpoch: string
  attachment: {
    state: string
    stage: string
    last_error: string | null
    worktree_id: string | null
    terminal_handle: string | null
    setup_state: string
    effects: unknown[]
    residualResources: unknown[]
  }
  /** Absent from hosts that predate automatic release. */
  autoReleaseAt?: string | null
  /** Absent from hosts that predate Keep open. */
  keptOpen?: boolean
  /** The execution host's GUI label for the worker's tab; absent from older hosts. */
  guiLabel?: string | null
  terminal: unknown
  observation: {
    status: string
    exactWorker: boolean
    reason?: string
    /** Absent from servers that predate the field; absence is unknown, not "not waiting". */
    agentWait?: RuntimeTerminalInteractiveWait | null
    modelWait?: FleetModelWait
  }
}> {
  const server = await resolvePinnedFederatedServer(runtime, federated)
  return (await runtime.callOrchestrationWorkerServer(
    server.environmentId,
    'orchestration.federationShow',
    { dispatchId: federated.dispatch_id },
    15_000,
    undefined,
    { expectedEnvironmentPairingRevision: server.pairingRevision }
  )) as Awaited<ReturnType<typeof callFederatedWorkerShow>>
}
