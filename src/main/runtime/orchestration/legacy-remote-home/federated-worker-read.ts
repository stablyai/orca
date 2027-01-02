import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type {
  ORCHESTRATION_WORKER_READ_SOURCES,
  OrchestrationWorkerReadResult
} from '#shared/orchestration/workers/orchestration-worker-output'
import {
  ORCHESTRATION_FEDERATION_READ_ARCHIVE_RUNTIME_CAPABILITY,
  ORCHESTRATION_FEDERATION_STRUCTURED_READ_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import type { OrchestrationDb } from '../db/orchestration-db'
import { OrchestrationError } from '../orchestration-error'
import { getOrchestrationPeerCapabilityCache } from '../federation/orchestration-peer-capability-cache'
import type { FederatedDispatchRow } from '../db/orchestration-records'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { resolvePinnedFederatedServer } from './pinned-federated-server'

export async function readFederatedWorkerOutput(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  server: Awaited<ReturnType<typeof resolvePinnedFederatedServer>>
  federated: FederatedDispatchRow
  dispatchId: string
  source: (typeof ORCHESTRATION_WORKER_READ_SOURCES)[number] | undefined
  cursor: string | number | undefined
  limit: number | undefined
}) {
  const observationFence = args.db.observationFences.captureFederatedDispatchObservationFence(
    args.dispatchId
  )
  if (!observationFence) {
    throw new OrchestrationError(
      'dispatch_not_found',
      `Federated Worker Dispatch ${args.dispatchId} has no observation projection.`
    )
  }
  const capabilities = getOrchestrationPeerCapabilityCache(args.runtime)
  const known = capabilities.knownSupport(
    args.federated.peer_fingerprint,
    args.federated.remote_runtime_epoch,
    ORCHESTRATION_FEDERATION_STRUCTURED_READ_RUNTIME_CAPABILITY
  )
  const expectedRuntimeEpoch = known?.runtimeEpoch ?? args.federated.remote_runtime_epoch
  const remote = await args.runtime.parts.orchestration.callOrchestrationWorkerServer(
    args.server.environmentId,
    'orchestration.federationReadOutput',
    {
      dispatchId: args.dispatchId,
      cursor: args.cursor,
      limit: args.limit,
      source: args.source
    },
    15_000,
    undefined,
    { expectedEnvironmentPairingRevision: args.server.pairingRevision }
  )
  capabilities.remember(
    args.federated.peer_fingerprint,
    remote.runtimeEpoch,
    ORCHESTRATION_FEDERATION_STRUCTURED_READ_RUNTIME_CAPABILITY,
    true,
    expectedRuntimeEpoch
  )
  projectRemoteRuntimeEpoch(args.db, observationFence, remote.runtimeEpoch)
  return {
    ...remote.output,
    server: { environmentId: args.server.environmentId, name: args.server.name },
    remoteRuntimeEpoch: remote.runtimeEpoch
  }
}

function projectRemoteRuntimeEpoch(
  db: OrchestrationDb,
  fence: NonNullable<
    ReturnType<OrchestrationDb['observationFences']['captureFederatedDispatchObservationFence']>
  >,
  runtimeEpoch: string
): void {
  db.observationFences.projectFederatedDispatchObservation(fence, () => {
    db.federatedDispatches.updateFederatedDispatchRuntimeEpoch(fence.dispatch_id, runtimeEpoch)
  })
}
/** Strictly read-only archive read on a pinned paired server: no epoch writes, no cache writes, no live fallback. */
export async function readFederatedWorkerArchiveOnly(args: {
  runtime: OrcaRuntimeService
  server: Awaited<ReturnType<typeof resolvePinnedFederatedServer>>
  peerFingerprint: string
  remoteRuntimeEpoch?: string
  dispatchId: string
  source: (typeof ORCHESTRATION_WORKER_READ_SOURCES)[number] | undefined
  cursor: string | number | undefined
  limit: number | undefined
}): Promise<OrchestrationWorkerReadResult> {
  const known = args.remoteRuntimeEpoch
    ? getOrchestrationPeerCapabilityCache(args.runtime).knownSupport(
        args.peerFingerprint,
        args.remoteRuntimeEpoch,
        ORCHESTRATION_FEDERATION_READ_ARCHIVE_RUNTIME_CAPABILITY
      )
    : undefined
  if (known?.supported === false) {
    throw new OrchestrationError(
      'archive_unavailable',
      `Dispatch ${args.dispatchId} was released without a preserved output archive.`
    )
  }
  let remote: { runtimeEpoch: string; output: OrchestrationWorkerReadResult }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callOrchestrationWorkerServer returns the federationReadArchive response shape.
    remote = (await args.runtime.parts.orchestration.callOrchestrationWorkerServer(
      args.server.environmentId,
      'orchestration.federationReadArchive',
      {
        dispatchId: args.dispatchId,
        cursor: args.cursor,
        limit: args.limit,
        source: args.source
      },
      15_000,
      undefined,
      { expectedEnvironmentPairingRevision: args.server.pairingRevision }
    )) as { runtimeEpoch: string; output: OrchestrationWorkerReadResult }
  } catch (error) {
    if (error instanceof OrchestrationError && isMethodMissing(error, HOSTS_BEFORE.v1_4_327)) {
      throw new OrchestrationError(
        'archive_unavailable',
        `Execution host ${args.server.environmentId} does not support read-only archive previews.`
      )
    }
    throw error
  }
  // Refuse anything not marked archived even on a peer answering the archive RPC.
  if (remote.output.archived !== true) {
    throw new OrchestrationError(
      'archive_unavailable',
      `Dispatch ${args.dispatchId} was released without a preserved output archive.`
    )
  }
  return remote.output
}
