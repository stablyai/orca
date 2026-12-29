import type { RuntimeOrchestrationPart } from '../runtime-orchestration-part'
import { OrchestrationError } from '../orchestration-error'
import type { FederatedDispatchRow } from '../db/orchestration-records'
import { RuntimeEnvironmentStoreError } from '#shared/remote-runtime/host-store/runtime-environment-store-records'

type PinnedServerRuntime = {
  parts: { orchestration: Pick<RuntimeOrchestrationPart, 'resolveOrchestrationWorkerServer'> }
}

export async function resolvePinnedRemoteServer(
  runtime: PinnedServerRuntime,
  environmentId: string,
  peerFingerprint: string,
  environmentName: string
) {
  let server
  try {
    server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(environmentId)
  } catch (error) {
    // Not found: removed, or re-paired, which adds the server as a new environment.
    if (error instanceof RuntimeEnvironmentStoreError && error.code === 'invalid_argument') {
      throw new OrchestrationError(
        'peer_changed',
        `Saved environment ${environmentName} is no longer a paired server here, so this Orca cannot reach this worker. Re-pairing adds the server as a new environment.`
      )
    }
    throw error
  }
  if (server.peerFingerprint !== peerFingerprint) {
    throw new OrchestrationError(
      'peer_changed',
      `Saved environment ${environmentName} now identifies a different Orca server.`
    )
  }
  return server
}

export async function resolvePinnedFederatedServer(
  runtime: PinnedServerRuntime,
  federated: FederatedDispatchRow
) {
  return resolvePinnedRemoteServer(
    runtime,
    federated.environment_id,
    federated.peer_fingerprint,
    federated.environment_name
  )
}
