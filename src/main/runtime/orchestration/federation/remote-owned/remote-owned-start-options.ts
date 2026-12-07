import { createHash } from 'node:crypto'
import { ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS } from '../../../../../shared/orchestration/orchestration-timing-budgets'
import {
  ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_READONLY_RUNTIME_CAPABILITY
} from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { WorkerStartInput } from '../../../rpc/methods/orchestration/worker/start/worker-start-input'
import { getOrchestrationPeerCapabilityCache } from '../orchestration-peer-capability-cache'
import type { OrchestrationWorkerServer } from '../environment-transport'

/** Whether the server runs the workers placed on it as its own; an older one keeps today's remote attachments. */
export async function serverOwnsPlacedWorkers(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer
): Promise<boolean> {
  return serverSupports(runtime, server, ORCHESTRATION_REMOTE_OWNED_WORKERS_RUNTIME_CAPABILITY)
}

export async function serverSupports(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer,
  capability: string
): Promise<boolean> {
  const decision = await getOrchestrationPeerCapabilityCache(runtime).resolve({
    peerFingerprint: server.peerFingerprint,
    expectedRuntimeEpoch: null,
    capability,
    probe: async () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get answers RuntimeStatus; the cache reads only its capabilities and runtime ID.
      (await runtime.callOrchestrationWorkerServer(
        server.environmentId,
        'status.get',
        undefined,
        ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
        undefined,
        { expectedEnvironmentPairingRevision: server.pairingRevision }
      )) as RuntimeStatus
  })
  return decision.supported
}

/** Freshly probes `status.get` so a restarted or downgraded server cannot pass on a stale cache hit. */
export async function verifyServerSupportsWorkerReadOnly(
  runtime: OrcaRuntimeService,
  server: OrchestrationWorkerServer
): Promise<boolean> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get answers RuntimeStatus; only capabilities and runtimeId are read.
  const status = (await runtime.callOrchestrationWorkerServer(
    server.environmentId,
    'status.get',
    undefined,
    ORCHESTRATION_CONTRACT_PREFLIGHT_TIMEOUT_MS,
    undefined,
    { expectedEnvironmentPairingRevision: server.pairingRevision }
  )) as RuntimeStatus
  const supported =
    status.capabilities?.includes(ORCHESTRATION_WORKER_READONLY_RUNTIME_CAPABILITY) === true
  if (typeof status.runtimeId === 'string' && status.runtimeId.length > 0) {
    const cache = getOrchestrationPeerCapabilityCache(runtime)
    cache.observeEpoch(server.peerFingerprint, status.runtimeId)
    cache.remember(
      server.peerFingerprint,
      status.runtimeId,
      ORCHESTRATION_WORKER_READONLY_RUNTIME_CAPABILITY,
      supported
    )
  }
  return supported
}

/** The caller's options a server's start takes; this Orca's own fields, and a lineage claim the
 *  caller made itself, stay here. */
export function serverStartOptions(params: WorkerStartInput) {
  const {
    from: _from,
    run: _run,
    on: _on,
    task: _task,
    deps: _deps,
    parent: _parent,
    chatLineage: _chatLineage,
    inheritedLaunchPreferences: _inheritedLaunchPreferences,
    inheritedWorktree: _inheritedWorktree,
    ...options
  } = params
  return options
}

/** One ID for the Task here and the start there, from the start's retry key, so a retry finds both. */
export function adoptedTaskId(key: string): string {
  return `task_${createHash('sha256').update(`task\n${key}`).digest('hex').slice(0, 12)}`
}
