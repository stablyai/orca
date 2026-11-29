import type { WorkerTerminalReleaseRuntime } from '../terminal-authority/release/worker-terminal-release-runtime'
import { OrchestrationError } from '../orchestration-error'
import type { FederatedDispatchRow } from '../db/orchestration-records'
import { RuntimeEnvironmentStoreError } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'

export async function resolvePinnedFederatedServer(
  runtime: Pick<WorkerTerminalReleaseRuntime, 'resolveOrchestrationWorkerServer'>,
  federated: FederatedDispatchRow
) {
  let server
  try {
    server = await runtime.resolveOrchestrationWorkerServer(federated.environment_id)
  } catch (error) {
    // Not found: removed, or re-paired, which adds the server as a new environment.
    if (error instanceof RuntimeEnvironmentStoreError && error.code === 'invalid_argument') {
      throw new OrchestrationError(
        'peer_changed',
        `Saved environment ${federated.environment_name} is no longer a paired server here, so this Kairo cannot reach this worker. Re-pairing adds the server as a new environment.`
      )
    }
    throw error
  }
  if (server.peerFingerprint !== federated.peer_fingerprint) {
    throw new OrchestrationError(
      'peer_changed',
      `Saved environment ${federated.environment_name} now identifies a different Kairo server.`
    )
  }
  return server
}
