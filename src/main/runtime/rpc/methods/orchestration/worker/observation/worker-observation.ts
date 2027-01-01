import { parseWorkerTerminalHostScope } from '../../../../../../../shared/orchestration/workers/worker-terminal-host-scope'
import type {
  RuntimeTerminalInteractiveWait,
  RuntimeTerminalShow
} from '../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { FleetAgentStatusEvidence } from '#shared/orchestration/fleet/orchestration-fleet-agent-status-evidence'
import type { WorkerObservationRuntime } from '../../../../../orchestration/terminal-authority/release/worker-terminal-release-runtime'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type {
  FleetModelWait,
  OrchestrationFleetWorker
} from '../../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { projectWorkerFleet } from '../fleet/worker-list-projection'
import { confirmRestingAgents } from '../fleet/resting-agent-confirmation'
import { createSessionWorkerLivenessReader } from '../../../../../orchestration/workers/lifecycle/session-worker-liveness'
import { inspectSessionWorker } from './session-worker-observation'
import type {
  DispatchContextRow,
  FederatedDispatchRow,
  WorkerDispatchRow
} from '../../../../../orchestration/db/orchestration-records'
import { exposeDispatchContext, readDispatchSuccessor } from './dispatch-context-exposure'
import { resolvePinnedFederatedServer } from '../../../../../orchestration/legacy-remote-home/pinned-federated-server'
import type { WorkerGui } from '../../../../../../../shared/orchestration/workers/worker-gui'

/** The live GUI label and navigation target of a worker's tab or chat; explicit null when unknown. */
export function workerGuiFields(
  runtime: {
    parts: { mail: { orchestrationSenderNames: { workerGui(dispatchId: string): WorkerGui } } }
  },
  dispatchId: string
): { guiLabel: string | null; guiTarget: WorkerGui['target'] } {
  const gui = runtime.parts.mail.orchestrationSenderNames.workerGui(dispatchId)
  return { guiLabel: gui.label, guiTarget: gui.target }
}

/** worker-show for a Dispatch that never got a worker row; its GUI label still comes from live tabs. */
export async function showContextOnlyWorkerWithGui(
  runtime: Parameters<typeof showContextOnlyWorker>[0] & {
    parts: { mail: { orchestrationSenderNames: { workerGui(dispatchId: string): WorkerGui } } }
  },
  db: OrchestrationDb,
  dispatch: DispatchContextRow
) {
  const shown = await showContextOnlyWorker(runtime, db, dispatch)
  return { ...shown, ...workerGuiFields(runtime, dispatch.id) }
}

/** Recover live handles by recorded process incarnation so stale durable handles cannot hide and leak running workers. */
export async function inspectWorkerTerminal(
  runtime: WorkerObservationRuntime,
  db: OrchestrationDb,
  dispatchId: string
): Promise<{
  terminal: RuntimeTerminalShow | null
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
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  const terminalHandle =
    worker?.agent_terminal_handle ??
    db.dispatches.getDispatchContextById(dispatchId)?.assignee_handle
  if (!terminalHandle) {
    return { terminal: null, exact: false, status: 'unattached', terminalHandle: null }
  }
  const session = await inspectSessionWorker(runtime, db, dispatchId, terminalHandle)
  if (session) {
    return session
  }
  let effectiveHandle = terminalHandle
  let terminal = await runtime.parts.queries.showTerminal(effectiveHandle).catch(() => null)
  if (!terminal) {
    // Remint by exact incarnation after durable-handle loss so show/release reach the live process; workerList never performs this inspection.
    const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
    const reminted = resource?.process_incarnation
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
    // The re-mint above failed, so no live handle resolved; report the durable handle unresolved.
    return { terminal: null, exact: false, status: 'missing', terminalHandle: null }
  }
  const paneKey = runtime.parts.records.getTerminalPaneKey(effectiveHandle)
  const processIncarnation = runtime.parts.records.getTerminalProcessIncarnation(effectiveHandle)
  const exact = db.workerAuthority.isObservedWorkerProcessCurrent({
    dispatchId,
    paneKey,
    processIncarnation
  })
  if (!exact) {
    if (!paneKey && terminal.connected === false && processIncarnation) {
      const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
      if (
        resource?.process_incarnation === processIncarnation &&
        // Lost contact looks the same here; only the host's own answer proves the process ended.
        (await runtime.parts.ptyHost.inspectTerminalProcessIncarnationLiveness(
          processIncarnation,
          resource.host_scope
        )) === 'exited'
      ) {
        return { terminal: null, exact, status: 'missing', terminalHandle: null }
      }
    }
    return { terminal, exact, status: 'identity_changed', terminalHandle: effectiveHandle }
  }
  // Dropped relays clear connected without proving death; reuse showTerminal's host verdict and prompt scan.
  // Exact identity is required so another process's prompt cannot become this worker's blocker.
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
  if (verdict?.status === 'live') {
    return { terminal, exact, status: 'live', agentWait, terminalHandle: effectiveHandle }
  }
  if (!verdict) {
    const dispatch = db.dispatches.getDispatchContextById(dispatchId)
    const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)
    const persistedHostScope = parseWorkerTerminalHostScope(
      dispatch?.host_scope ?? resource?.host_scope ?? null
    )
    const currentHostScope =
      runtime.parts.orchestration.getOrchestrationDispatchAuthority(effectiveHandle)?.hostScope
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
    // Main's rows carry the host's verdict; `connected` alone is the old word.
    if (terminal.verdict === 'unverifiable') {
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
      status: terminal.verdict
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
  runtime: WorkerObservationRuntime,
  db: OrchestrationDb,
  dispatch: DispatchContextRow
) {
  const successor = await readDispatchSuccessor(db, dispatch.id)
  const observation = await inspectWorkerTerminal(runtime, db, dispatch.id)
  const statuses = await readShownWorkerStatuses(runtime, db, dispatch.id)
  const shownDispatch = db.dispatches.getDispatchContextById(dispatch.id) ?? dispatch
  return {
    dispatch: { ...exposeDispatchContext(shownDispatch), ...successor },
    worker: exposeContextOnlyWorker(shownDispatch),
    projection: projectFleetWorker(runtime, db, dispatch.id, { forShow: true, statuses }),
    terminal: observation.exact ? observation.terminal : null,
    observation: exposeObservation(observation),
    terminalResource: null
  }
}

// Decode residual_resources once and emit only residualResources; competing raw/parsed forms obscure authority.
export function exposeWorker(worker: WorkerDispatchRow) {
  const startOptions: unknown = JSON.parse(worker.start_options)
  if (startOptions && typeof startOptions === 'object' && 'itemWaitEvent' in startOptions) {
    delete startOptions.itemWaitEvent
  }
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
    startOptions,
    lastError: worker.last_error,
    createdAt: worker.created_at,
    updatedAt: worker.updated_at
  }
}

/** Read before the rows shown beside the projection: the presence check waits. */
export function readShownWorkerStatuses(
  runtime: WorkerObservationRuntime,
  db: OrchestrationDb,
  dispatchId: string
): Promise<readonly FleetAgentStatusEvidence[]> {
  return confirmRestingAgents(
    runtime,
    db.terminalListing.listWorkerTerminalResources({ dispatchIds: [dispatchId], limit: 1 }),
    runtime.parts.orchestration.getOrchestrationFleetAgentStatusSnapshot(),
    Date.now()
  )
}

type FleetWorkerPageOptions = { forShow?: true; statuses?: readonly FleetAgentStatusEvidence[] }

/** Use the same agent verdict as worker-list: a live PTY does not prove its agent is live, especially when list recovery points to show. */
export function projectFleetWorkerPage(
  runtime: WorkerObservationRuntime,
  db: OrchestrationDb,
  dispatchId: string,
  options?: FleetWorkerPageOptions
): ReturnType<typeof projectWorkerFleet> | null {
  const rows = db.terminalListing.listWorkerTerminalResources({
    dispatchIds: [dispatchId],
    limit: 1
  })
  if (rows.length === 0) {
    return null
  }
  const now = Date.now()
  const statuses =
    options?.statuses ?? runtime.parts.orchestration.getOrchestrationFleetAgentStatusSnapshot()
  return projectWorkerFleet({
    rows,
    attentionFacts: db.terminalListing.getWorkerAttentionFactsForDispatches([dispatchId], now),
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
  runtime: WorkerObservationRuntime,
  db: OrchestrationDb,
  dispatchId: string,
  options?: FleetWorkerPageOptions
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
  runtime: WorkerObservationRuntime,
  federated: FederatedDispatchRow
): Promise<RpcResultByMethod['orchestration.federationShow']> {
  const server = await resolvePinnedFederatedServer(runtime, federated)
  return await runtime.parts.orchestration.callOrchestrationWorkerServer(
    server.environmentId,
    'orchestration.federationShow',
    { dispatchId: federated.dispatch_id },
    15_000,
    undefined,
    { expectedEnvironmentPairingRevision: server.pairingRevision }
  )
}
