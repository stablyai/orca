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
import { readLegacyFederatedTerminal } from './worker-legacy-federated-read'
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
  // Older hosts shipped federationReadOutput before its capability; downgrade only on method_not_found.
  const known = capabilities.knownSupport(
    args.federated.peer_fingerprint,
    args.federated.remote_runtime_epoch,
    ORCHESTRATION_FEDERATION_STRUCTURED_READ_RUNTIME_CAPABILITY
  )
  const expectedRuntimeEpoch = known?.runtimeEpoch ?? args.federated.remote_runtime_epoch
  if (known?.supported === false) {
    const legacy = await readLegacy(args)
    projectRemoteRuntimeEpoch(args.db, observationFence, legacy.remoteRuntimeEpoch)
    if (legacy.remoteRuntimeEpoch !== expectedRuntimeEpoch) {
      capabilities.observeEpoch(args.federated.peer_fingerprint, legacy.remoteRuntimeEpoch)
    }
    return legacy
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: federationReadOutput answers this shape.
    const remote = (await args.runtime.parts.orchestration.callOrchestrationWorkerServer(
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
    )) as { runtimeEpoch: string; output: OrchestrationWorkerReadResult }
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
  } catch (error) {
    if (!(error instanceof OrchestrationError) || error.code !== 'method_not_found') {
      throw error
    }
    const legacy = await readLegacy(args)
    capabilities.remember(
      args.federated.peer_fingerprint,
      legacy.remoteRuntimeEpoch,
      ORCHESTRATION_FEDERATION_STRUCTURED_READ_RUNTIME_CAPABILITY,
      false,
      expectedRuntimeEpoch
    )
    projectRemoteRuntimeEpoch(args.db, observationFence, legacy.remoteRuntimeEpoch)
    return legacy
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

function readLegacy(args: Parameters<typeof readFederatedWorkerOutput>[0]) {
  return readLegacyFederatedTerminal({
    runtime: args.runtime,
    server: args.server,
    federated: args.federated,
    workerState: args.db.workerDispatches.getWorkerDispatch(args.dispatchId)?.state ?? 'unknown',
    dispatchId: args.dispatchId,
    source: args.source,
    cursor: args.cursor,
    limit: args.limit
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
    if (error instanceof OrchestrationError && error.code === 'method_not_found') {
      throw new OrchestrationError(
        'archive_unavailable',
        `Dispatch ${args.dispatchId} was released without a preserved output archive.`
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
