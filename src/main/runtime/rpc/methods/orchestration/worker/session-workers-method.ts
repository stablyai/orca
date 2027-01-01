import type {
  FleetDurableWorker,
  OrchestrationFleetWorker
} from '#shared/orchestration/fleet/orchestration-fleet-projection'
import {
  ORCHESTRATION_SESSION_WORKERS_METHOD,
  type OrchestrationSessionWorker,
  type OrchestrationSessionWorkersResult
} from '#shared/orchestration-session-workers'
import { SessionWorkersParams } from '#shared/rpc-contract/orchestration/orchestration-worker-release-schemas-params'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { FederatedDispatchRow } from '../../../../orchestration/db/orchestration-records'
import type { BatchedDispatchWorkerRows } from '../../../../orchestration/db/dispatch-context/batch-worker-lineage'
import type { DispatchWorkerSelector } from '../../../../orchestration/db/dispatch-context/dispatch-worker-reads'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import {
  prefetchedSessionParties,
  type SessionPartyReader
} from '../../../../orchestration/addressing/session-party-reader'
import { structuredWorkerIdentities } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import type { RuntimeHostPart } from '../../../../construction/runtime-host-part'
import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import type { ChatHostRuntime } from '../../../../session-tabs/chat/structured-chat-host-contract'
import type { PaneAgentsPart } from '../../../../agent-session/status/pane-agents-part'
import {
  ensureSessionWorkerRecords,
  inspectSessionWorker
} from './observation/session-worker-observation'
import { createSessionWorkerLivenessReader } from '../../../../orchestration/workers/lifecycle/session-worker-liveness'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { projectWorkerFleet } from './fleet/worker-list-projection'
import { confirmRestingAgents } from './fleet/resting-agent-confirmation'
import { readCachedFederatedFleetSnapshots } from '../../../../orchestration/legacy-remote-home/federated-fleet-observation-cache'
import {
  applyFederatedFleetObservations,
  type FederatedFleetRuntime
} from '../../../../orchestration/legacy-remote-home/federated-fleet-snapshot'
import { latestLiveAgentStatusRowsByPaneKey } from '#shared/agent-status/live-agent-status-rows'
import { readRemoteSessionWorkers } from './session-worker-remote'
import {
  listRemoteWorkerDispatchesByCreatorSession,
  type RemoteWorkerSessionRow
} from '../../../../orchestration/db/remote-owned/remote-worker-session-reads'
import {
  projectTerminalPresence,
  type TerminalPresenceCandidate,
  type PartialTerminalPresenceReads
} from './session-worker-terminal-presence'
import {
  filterDispatchFleetStatusRows,
  hasPendingQuestion,
  projectSessionWorker,
  sessionWorkerActivity,
  workerResultSummary
} from './session-worker-projection'

export { hasPendingQuestion, sessionWorkerActivity, workerResultSummary }

export const ORCHESTRATION_SESSION_WORKERS_METHODS = [
  defineOrchestrationMethod({
    name: ORCHESTRATION_SESSION_WORKERS_METHOD,
    access: { kind: 'reads', targets: { session: 'session' } },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused', viewWindow: 'own-fact' },
    params: SessionWorkersParams,
    handler: async (params, { runtime }): Promise<OrchestrationSessionWorkersResult> => ({
      workers: await readSessionWorkers(runtime, params.session, { lostTerminalsEnded: true }),
      workerNotices: true
    })
  })
]

export type SessionWorkersRuntime = ChatHostRuntime &
  FederatedFleetRuntime &
  PartialTerminalPresenceReads & {
    parts: {
      host: Pick<RuntimeHostPart, 'getAgentStatusSnapshotFn'>
      orchestration: Pick<
        RuntimeOrchestrationPart,
        'getOrchestrationDb' | 'getOrchestrationFleetAgentStatusSnapshot'
      >
      agents: Pick<PaneAgentsPart, 'checkTerminalAgentPresence'>
    }
  }

/** For surfaces that only show workers: an open terminal worker whose terminal its host can't find at all reads as
 *  `stopped`, as one that exited without reporting does. Its Dispatch stays open, so a coordinator's read leaves this off. */
export type DispatchWorkersReadOptions = {
  lostTerminalsEnded?: boolean
  prefetched?: BatchedDispatchWorkerRows
  signal?: AbortSignal
}

/** The workers a chat started, newest first, as its execution host sees them; with `connectorOnly`,
 *  only those a turn its connector conversation woke started. */
export async function readSessionWorkers(
  runtime: SessionWorkersRuntime,
  session: string,
  options: { connectorOnly?: boolean } & DispatchWorkersReadOptions = {}
): Promise<OrchestrationSessionWorker[]> {
  let remoteDispatches: RemoteWorkerSessionRow[] | undefined
  const local = await readSelectedWorkers(
    runtime,
    { session, connectorOnly: options.connectorOnly === true },
    options,
    (listing) => {
      remoteDispatches = listing
    }
  )
  const remote = readRemoteSessionWorkers(
    remoteDispatches ??
      listRemoteWorkerDispatchesByCreatorSession(
        runtime.parts.orchestration.getOrchestrationDb(),
        session,
        options.connectorOnly === true
      )
  )
  return remote.length === 0
    ? local
    : [...local, ...remote].sort((a, b) => b.startedAt - a.startedAt)
}

/** These Dispatches' workers, newest first, read in one pass over the worker records. */
export async function readDispatchWorkers(
  runtime: SessionWorkersRuntime,
  dispatchIds: readonly string[],
  options: DispatchWorkersReadOptions = {}
): Promise<OrchestrationSessionWorker[]> {
  if (dispatchIds.length === 0) {
    return []
  }
  return readSelectedWorkers(runtime, { dispatchIds }, options)
}

async function readSelectedWorkers(
  runtime: SessionWorkersRuntime,
  selector: DispatchWorkerSelector,
  options: DispatchWorkersReadOptions,
  onRemoteDispatches?: (rows: RemoteWorkerSessionRow[]) => void
): Promise<OrchestrationSessionWorker[]> {
  const signal = options.signal
  signal?.throwIfAborted()
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const now = Date.now()
  // Off the runtime's thread: wide worker, Task, federated, party and projected attention rows for every listed Dispatch.
  const reader = orchestrationReader()
  const { rows, attentionFacts, federatedDispatches, chatParties, remoteDispatches } =
    await reader.read(db, 'dispatchWorkerListing', { ...selector, now }, signal)
  signal?.throwIfAborted()
  if (remoteDispatches) {
    // Handed back for the caller's own merge, so no second read leaves the reader thread.
    onRemoteDispatches?.(remoteDispatches)
  }
  if (rows.length === 0) {
    return []
  }
  const rowIds = rows.map((row) => row.dispatchId)
  const parties = chatParties.length > 0 ? prefetchedSessionParties(db, chatParties) : undefined
  const { fleet, chatStatusRows } = await projectDispatchFleet(runtime, rows, attentionFacts, now, {
    federatedRows: options.prefetched
      ? [...options.prefetched.federatedDispatches.values()]
      : federatedDispatches,
    ...(parties ? { parties } : {})
  })
  signal?.throwIfAborted()
  // Read dispatch metadata after async fleet observation when not prefetched so writes that landed
  // while waiting on a host (e.g. note/state transitions) are reflected in the projection.
  const batch =
    options.prefetched ??
    (await reader.read(db, 'dispatchWorkerRows', { dispatchIds: rowIds }, signal))
  signal?.throwIfAborted()
  const resourcesFromListing = new Map<string, NonNullable<(typeof rows)[number]['resource']>>()
  for (const row of rows) {
    if (row.resource && isStructuredWorkerHandle(row.resource.terminal_handle)) {
      resourcesFromListing.set(row.resource.terminal_handle, row.resource)
    }
  }
  const uncachedHandles = rows.flatMap((row) => {
    const h =
      batch.workerDispatches.get(row.dispatchId)?.agent_terminal_handle ??
      batch.dispatches.get(row.dispatchId)?.assignee_handle
    return h &&
      isStructuredWorkerHandle(h) &&
      !structuredWorkerIdentities.get(h) &&
      !batch.resourcesByHandle.has(h) &&
      !resourcesFromListing.has(h)
      ? [h]
      : []
  })
  const fetchedResourcesByHandle =
    uncachedHandles.length > 0
      ? (
          await reader.read(
            db,
            'dispatchWorkerRows',
            {
              dispatchIds: [],
              structuredHandles: uncachedHandles
            },
            signal
          )
        ).resourcesByHandle
      : batch.resourcesByHandle
  signal?.throwIfAborted()
  const resourcesByHandle =
    resourcesFromListing.size > 0
      ? new Map([...resourcesFromListing, ...fetchedResourcesByHandle])
      : fetchedResourcesByHandle
  const reads: { read: OrchestrationSessionWorker; candidate: TerminalPresenceCandidate }[] = []
  for (const worker of fleet.workers) {
    signal?.throwIfAborted()
    const durable = fleet.durable.get(worker.dispatchId)
    if (durable) {
      const observed = await withStructuredLiveness(runtime, db, worker, durable)
      reads.push({
        read: projectSessionWorker(batch, resourcesByHandle, observed, durable, chatStatusRows),
        candidate: { worker: observed, durable }
      })
    }
  }
  signal?.throwIfAborted()
  return options.lostTerminalsEnded
    ? projectTerminalPresence(runtime, reads)
    : reads.map(({ read }) => read)
}

/** The fleet projection of these rows: this machine's statuses, session records and paired hosts' verdicts. */
export async function projectDispatchFleet(
  runtime: SessionWorkersRuntime,
  rows: ReturnType<OrchestrationDb['terminalListing']['listWorkerTerminalResources']>,
  attentionFacts: ReturnType<
    OrchestrationDb['terminalListing']['getWorkerAttentionFactsForDispatches']
  >,
  now: number,
  read: {
    federatedRows?: readonly FederatedDispatchRow[]
    evidence?: DispatchFleetEvidence
    parties?: SessionPartyReader
  } = {}
) {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  await ensureSessionWorkerRecords(runtime, rows)
  const { statuses: reported, chatStatusRows } =
    read.evidence ?? readDispatchFleetEvidence(runtime, rows)
  const statuses = await confirmRestingAgents(runtime, rows, reported, now)
  const fleet = projectWorkerFleet({
    rows,
    attentionFacts,
    statuses,
    limit: rows.length,
    now,
    completeProjection: true,
    observeSession: createSessionWorkerLivenessReader(db, statuses, undefined, {
      parties: read.parties,
      includeResumeGuidance: true
    })
  })
  // This machine's statuses cover only its own panes; a paired host's worker needs that host's verdict.
  const openIds = new Set(
    rows.flatMap((row) => (isOpenDispatch(row.dispatchStatus) ? [row.dispatchId] : []))
  )
  const federated = await readCachedFederatedFleetSnapshots({
    runtime,
    db,
    dispatchIds: rows.map((row) => row.dispatchId),
    isOpen: (dispatchId) => openIds.has(dispatchId),
    ...(read.federatedRows ? { federatedRows: read.federatedRows } : {})
  })
  if (federated) {
    applyFederatedFleetObservations(fleet, federated, fleet.durable)
  }
  return { fleet, chatStatusRows }
}

/** This machine's agent statuses, once for any number of projections. */
export type DispatchFleetEvidence = {
  statuses: ReturnType<RuntimeOrchestrationPart['getOrchestrationFleetAgentStatusSnapshot']>
  chatStatusRows: ReturnType<typeof latestLiveAgentStatusRowsByPaneKey>
}

export function readDispatchFleetEvidence(
  runtime: SessionWorkersRuntime,
  workerRows?: ReturnType<OrchestrationDb['terminalListing']['listWorkerTerminalResources']>
): DispatchFleetEvidence {
  const rows = filterDispatchFleetStatusRows(
    runtime.parts.host.getAgentStatusSnapshotFn?.() ?? [],
    workerRows
  )
  return {
    statuses: runtime.parts.orchestration.getOrchestrationFleetAgentStatusSnapshot(undefined, rows),
    chatStatusRows: latestLiveAgentStatusRowsByPaneKey(rows)
  }
}

function isOpenDispatch(status: string): boolean {
  return status === 'pending' || status === 'dispatched'
}

/** A chat worker publishes no agent-status row; read its session records, as worker-show does. */
export async function withStructuredLiveness(
  runtime: Parameters<typeof inspectSessionWorker>[0],
  db: OrchestrationDb,
  worker: OrchestrationFleetWorker,
  durable: FleetDurableWorker
): Promise<OrchestrationFleetWorker> {
  const handle = durable.agentTerminalHandle
  if (
    worker.liveness.verdict !== 'unverifiable' ||
    worker.host.kind === 'remote' ||
    !handle ||
    !isStructuredWorkerHandle(handle)
  ) {
    return worker
  }
  // Already observed against an installed structured host by createSessionWorkerLivenessReader.
  if (
    worker.liveness.reason === 'host_unavailable' &&
    worker.liveness.detail !== undefined &&
    getStructuredAgentSessionHost() !== null
  ) {
    return worker
  }
  const observed = await inspectSessionWorker(runtime, db, worker.dispatchId, handle)
  if (observed?.status === 'live') {
    return {
      ...worker,
      liveness: { verdict: 'live', observedAt: Date.now(), source: 'execution_host' }
    }
  }
  if (observed?.status === 'exited') {
    return { ...worker, liveness: { verdict: 'exited', source: 'execution_host' } }
  }
  return worker
}
