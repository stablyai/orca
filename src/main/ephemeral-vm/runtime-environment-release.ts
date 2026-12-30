import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { removeManagedOrcadEnvironment } from '../../shared/remote-runtime/host-store/runtime-environment-managed-orcad-store'
import {
  listEnvironments,
  removeEnvironment
} from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { getOrcadSshDeployment } from '../../shared/remote-runtime/host-catalog/runtime-environments'

/** Remove destroyed VM servers so managed tunnels stop reconnecting. */
export async function releaseEphemeralVmRuntimeEnvironments(
  userDataPath: string,
  runtime: Pick<EphemeralVmRuntimeRecord, 'runtimeEnvironmentId' | 'sshTargetId'>,
  // Same retirement as a Settings removal, so the host's session partition and transport go too.
  retireRemovedEnvironment: (environmentId: string) => void,
  expectedPairingRevision?: number
): Promise<void> {
  // Relay-era conversions may have recorded only the SSH target, not the server ID.
  const environments = (await listEnvironments(userDataPath)).filter(
    (entry) =>
      entry.id === runtime.runtimeEnvironmentId ||
      (runtime.sshTargetId !== undefined &&
        getOrcadSshDeployment(entry)?.sshTargetId === runtime.sshTargetId)
  )
  for (const environment of environments) {
    const revision = environment.pairingRevision ?? environment.createdAt
    const pinned =
      environment.id === runtime.runtimeEnvironmentId ? expectedPairingRevision : undefined
    if (pinned !== undefined && revision !== pinned) {
      continue
    }
    if (!environment.orcadDeployment) {
      await removeEnvironment(userDataPath, environment.id, revision)
      retireRemovedEnvironment(environment.id)
      continue
    }
    const { captureOrcadManagedTunnelClose } =
      await import('../managed-server/lifecycle/orcad-managed-tunnel')
    const close = captureOrcadManagedTunnelClose(environment.id, revision)
    await removeManagedOrcadEnvironment(userDataPath, environment.id, revision)
    if (await close()) {
      retireRemovedEnvironment(environment.id)
    }
  }
}
