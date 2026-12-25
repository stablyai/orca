import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { removeManagedOrcadEnvironment } from '../../shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import { removeEnvironment } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { listVmRuntimeEnvironments } from './vm-runtime-environments'
import { invalidateRuntimeEnvironmentTransport } from '../ipc/runtime-environments/runtime-environments'
import {
  retireRemovedRuntimeEnvironment,
  type RemovedServerStore
} from '../ipc/runtime-environments/catalog/runtime-environment-removal-cleanup'

export function releaseOwnedEphemeralVmRuntimeEnvironments(
  store: RemovedServerStore,
  userDataPath: string,
  handles: Pick<EphemeralVmRuntimeRecord, 'runtimeEnvironmentId' | 'sshTargetId'>,
  expectedPairingRevision?: number
): Promise<void> {
  return releaseEphemeralVmRuntimeEnvironments(
    userDataPath,
    handles,
    (id) =>
      retireRemovedRuntimeEnvironment(
        id,
        invalidateRuntimeEnvironmentTransport,
        store,
        userDataPath
      ),
    expectedPairingRevision
  )
}

/** Remove destroyed VM servers so managed tunnels stop reconnecting. */
export async function releaseEphemeralVmRuntimeEnvironments(
  userDataPath: string,
  runtime: Pick<EphemeralVmRuntimeRecord, 'runtimeEnvironmentId' | 'sshTargetId'>,
  // Same retirement as a Settings removal, so the host's session partition and transport go too.
  retireRemovedEnvironment: (environmentId: string) => void | Promise<void>,
  expectedPairingRevision?: number
): Promise<void> {
  for (const environment of await listVmRuntimeEnvironments(userDataPath, runtime)) {
    const revision = environment.pairingRevision ?? environment.createdAt
    const pinned =
      environment.id === runtime.runtimeEnvironmentId ? expectedPairingRevision : undefined
    if (pinned !== undefined && revision !== pinned) {
      continue
    }
    if (!environment.orcadDeployment) {
      await removeEnvironment(userDataPath, environment.id, revision)
      await retireRemovedEnvironment(environment.id)
      continue
    }
    const { captureOrcadManagedTunnelClose } =
      await import('../managed-server/lifecycle/orcad-managed-tunnel')
    const close = captureOrcadManagedTunnelClose(environment.id, revision)
    await removeManagedOrcadEnvironment(userDataPath, environment.id, revision)
    if (await close()) {
      await retireRemovedEnvironment(environment.id)
    }
  }
}
