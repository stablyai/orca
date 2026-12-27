import type { EphemeralVmRuntimeRecord } from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  getOrcadSshDeployment,
  type KnownRuntimeEnvironment
} from '../../shared/remote-runtime/host-catalog/runtime-environments'

/** The saved servers a VM record names, by server ID or by the SSH target they run over. */
export async function listVmRuntimeEnvironments(
  userDataPath: string,
  runtime: Pick<EphemeralVmRuntimeRecord, 'runtimeEnvironmentId' | 'sshTargetId'>
): Promise<KnownRuntimeEnvironment[]> {
  // Relay-era conversions may have recorded only the SSH target, not the server ID.
  return (await listEnvironments(userDataPath)).filter(
    (entry) =>
      entry.id === runtime.runtimeEnvironmentId ||
      (runtime.sshTargetId !== undefined &&
        getOrcadSshDeployment(entry)?.sshTargetId === runtime.sshTargetId)
  )
}
