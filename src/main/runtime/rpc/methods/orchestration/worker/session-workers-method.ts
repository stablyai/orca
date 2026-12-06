import type {
  FleetDurableWorker,
  OrchestrationFleetWorker
} from '../../../../../../shared/orchestration/fleet/orchestration-fleet-projection'
import { projectOrchestrationFleetWorker } from '../../../../../../shared/orchestration/fleet/orchestration-fleet-worker-projection'
import {
  ORCHESTRATION_SESSION_WORKERS_LIMIT,
  ORCHESTRATION_SESSION_WORKERS_METHOD,
  type OrchestrationSessionWorker,
  type OrchestrationSessionWorkersResult
} from '../../../../../../shared/orchestration-session-workers'
import { SessionWorkersParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-release-schemas-params'
import { chatAssigneeSessionId } from '../../../../orchestration/workers/lifecycle/chat-assignee'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { FederatedDispatchRow } from '../../../../orchestration/db/orchestration-records'
import type { BatchedDispatchWorkerRows } from '../../../../orchestration/db/dispatch-context/batch-worker-lineage'
import { orchestrationReader } from '../../../../orchestration/db/reader-worker/orchestration-reader-client'
import { projectWorkerAttentionInputs } from '../../../../orchestration/db/worker-terminal/worker-terminal-attention-query'
import {
  readSessionParties,
  type SessionPartyReader
} from '../../../../orchestration/addressing/session-party-reader'
import { structuredWorkerIdentities } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  ensureSessionWorkerRecords,
  inspectSessionWorker
} from './observation/session-worker-observation'
import { createSessionWorkerLivenessReader } from '../../../../orchestration/workers/lifecycle/session-worker-liveness'
import { isStructuredWorkerHandle } from '../../../../../../shared/orchestration/workers/structured-worker-handle'
import { projectWorkerFleet } from './fleet/worker-list-projection'
import { readCachedFederatedFleetSnapshots } from '../../../../orchestration/legacy-remote-home/federated-fleet-observation-cache'
import {
  applyFederatedFleetObservations,
  type FederatedFleetRuntime
} from '../../../../orchestration/legacy-remote-home/federated-fleet-snapshot'
import { latestLiveAgentStatusRowsByPaneKey } from '../../../../../../shared/agent-status/live-agent-status-rows'
import {
  projectTerminalPresence,
  type TerminalPresenceCandidate,
  type TerminalPresenceReads
} from './session-worker-terminal-presence'
import {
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
    params: SessionWorkersParams,
    handler: async (params, { runtime }): Promise<OrchestrationSessionWorkersResult> => ({
      workers: await readSessionWorkers(runtime, params.session, { lostTerminalsEnded: true }),
      workerNotices: true
    })
  })
]

export type SessionWorkersRuntime = Pick<
  OrcaRuntimeService,
  | 'getOrchestrationDb'
  | 'getOrchestrationFleetAgentStatusSnapshot'
  | 'ensureStructuredAgentSessionHost'
  | 'getAgentStatusSnapshotFn'
> &
  FederatedFleetRuntime &
  Partial<TerminalPresenceReads>

/** For surfaces that only show workers: an open terminal worker whose terminal its host can't find at all reads as
 *  `stopped`, as one that exited without reporting does. Its Dispatch stays open, so a coordinator's read leaves this off. */
export type DispatchWorkersReadOptions = {
  lostTerminalsEnded?: boolean
  prefetched?: BatchedDispatchWorkerRows
}

/** The workers a chat started, newest first, as its execution host sees them; with `connectorOnly`,
 *  only those a turn its connector conversation woke started. */
export async function readSessionWorkers(
  runtime: SessionWorkersRuntime,
  session: string,
  options: { connectorOnly?: boolean } & DispatchWorkersReadOptions = {}
): Promise<OrchestrationSessionWorker[]> {
  const db = runtime.getOrchestrationDb()
  const ids = db.listDispatchIdsCreatedBySession(session, ORCHESTRATION_SESSION_WORKERS_LIMIT)
  return readDispatchWorkers(
    runtime,
    options.connectorOnly
      ? ids.filter((id) => db.getDispatchContextById(id)?.creator_turn_source === 'connector')
      : ids,
    options
  )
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
  const db = runtime.getOrchestrationDb()
  // Off the runtime's thread: wide worker, Task and observation rows for every listed Dispatch.
  const reader = orchestrationReader()
  const { rows, attention } = await reader.read(db, 'dispatchWorkerListing', { dispatchIds })
  if (rows.length === 0) {
    return []
  }
  const now = Date.now()
  const rowIds = rows.map((row) => row.dispatchId)
  const chatSessionIds = rows.flatMap((row) => chatAssigneeSessionId(row.agentTerminalHandle) ?? [])
  const parties = chatSessionIds.length > 0 ? readSessionParties(db, chatSessionIds) : undefined
  const { fleet, chatStatusRows, statuses } = await projectDispatchFleet(
    runtime,
    rows,
    projectWorkerAttentionInputs(attention, now),
    now,
    {
      ...(options.prefetched
        ? { federatedRows: [...options.prefetched.federatedDispatches.values()] }
        : {}),
      ...(parties ? { parties } : {})
    }
  )
  // Read dispatch metadata after async fleet observation when not prefetched so writes that landed
  // while waiting on a host (e.g. note/state transitions) are reflected in the projection.
  const batch =
    options.prefetched ?? (await reader.read(db, 'dispatchWorkerRows', { dispatchIds: rowIds }))
  const uncachedHandles = rows.flatMap((row) => {
    const h =
      batch.workerDispatches.get(row.dispatchId)?.agent_terminal_handle ??
      batch.dispatches.get(row.dispatchId)?.assignee_handle
    return h &&
      isStructuredWorkerHandle(h) &&
      !structuredWorkerIdentities.get(h) &&
      !batch.resourcesByHandle.has(h)
      ? [h]
      : []
  })
  const resourcesByHandle =
    uncachedHandles.length > 0
      ? (
          await reader.read(db, 'dispatchWorkerRows', {
            dispatchIds: [],
            structuredHandles: uncachedHandles
          })
        ).resourcesByHandle
      : batch.resourcesByHandle
  const reads: { read: OrchestrationSessionWorker; candidate: TerminalPresenceCandidate }[] = []
  for (const worker of fleet.workers) {
    const durable = fleet.durable.get(worker.dispatchId)
    if (durable) {
      const observed = await withStructuredLiveness(runtime, db, worker, durable, statuses)
      reads.push({
        read: projectSessionWorker(batch, resourcesByHandle, observed, durable, chatStatusRows),
        candidate: { worker: observed, durable }
      })
    }
  }
  return options.lostTerminalsEnded
    ? projectTerminalPresence(runtime, reads)
    : reads.map(({ read }) => read)
}

/** The fleet projection of these rows: this machine's statuses, session records and paired hosts' verdicts. */
export async function projectDispatchFleet(
  runtime: SessionWorkersRuntime,
  rows: ReturnType<OrchestrationDb['listWorkerTerminalResources']>,
  attentionFacts: ReturnType<OrchestrationDb['getWorkerAttentionFactsForDispatches']>,
  now: number,
  read: {
    federatedRows?: readonly FederatedDispatchRow[]
    evidence?: DispatchFleetEvidence
    parties?: SessionPartyReader
  } = {}
) {
  const db = runtime.getOrchestrationDb()
  const { statuses, chatStatusRows } = read.evidence ?? readDispatchFleetEvidence(runtime)
  await ensureSessionWorkerRecords(runtime, rows)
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
  return { fleet, chatStatusRows, statuses }
}

/** This machine's agent statuses, once for any number of projections. */
export type DispatchFleetEvidence = {
  statuses: ReturnType<SessionWorkersRuntime['getOrchestrationFleetAgentStatusSnapshot']>
  chatStatusRows: ReturnType<typeof latestLiveAgentStatusRowsByPaneKey>
}

export function readDispatchFleetEvidence(runtime: SessionWorkersRuntime): DispatchFleetEvidence {
  const rows = runtime.getAgentStatusSnapshotFn?.() ?? []
  return {
    statuses: runtime.getOrchestrationFleetAgentStatusSnapshot(undefined, rows),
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
  durable: FleetDurableWorker,
  /** The statuses the Fleet projection read, so a re-projection reads the same evidence. */
  statuses: DispatchFleetEvidence['statuses'] = []
): Promise<OrchestrationFleetWorker> {
  const handle = durable.agentTerminalHandle
  if (worker.liveness.verdict !== 'unverifiable' || !handle || !isStructuredWorkerHandle(handle)) {
    return worker
  }
  const observed = await inspectSessionWorker(runtime, db, worker.dispatchId, handle)
  if (observed?.status === 'live') {
    return {
      ...worker,
      liveness: { verdict: 'live', observedAt: Date.now(), source: 'execution_host' }
    }
  }
  if (observed?.status === 'exited' && observed.agentAsleep) {
    // Re-project from the session reader Fleet uses, now that the records are loaded, so its
    // activity evidence, stage, waits and next action are the ones the normal path gives.
    const session = createSessionWorkerLivenessReader(db, statuses)(durable)
    return projectOrchestrationFleetWorker(
      durable,
      undefined,
      Date.now(),
      session?.status === 'asleep' ? session : { status: 'asleep' }
    )
  }
  if (observed?.status === 'exited') {
    return { ...worker, liveness: { verdict: 'exited', source: 'execution_host' } }
  }
  return worker
}
