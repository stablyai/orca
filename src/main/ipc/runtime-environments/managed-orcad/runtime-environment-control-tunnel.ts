import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getRuntimeSshAccess } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getSshConnectionManager } from '../../../ssh/targets/ssh-target-registry'
import { resolveManagedRuntimeEnvironment } from './runtime-environment-managed-tunnel'

/**
 * Reopen the SSH tunnel a server is reached through before its control socket dials, as its status
 * probe does: a verified server stops probing, and SSH stops redialling a lost host after a while.
 */
export async function reopenSshTunnelBeforeControlDial(
  userDataPath: string,
  environmentId: string
): Promise<void> {
  const environment = await resolveEnvironment(userDataPath, environmentId).catch(() => null)
  const access =
    environment?.connectionDependency === 'ssh-tunnel' ? getRuntimeSshAccess(environment) : null
  if (!access) {
    return
  }
  const status = getSshConnectionManager()?.getState(access.sshTargetId)?.status
  // A dial under way (the reconnect ladder's included) owns the host, and dialling would cancel it;
  // a rejected sign-in waits for the user, as the ladder does, instead of retrying into a lockout.
  if (
    status === 'connecting' ||
    status === 'deploying-relay' ||
    status === 'reconnecting' ||
    status === 'auth-failed'
  ) {
    return
  }
  await resolveManagedRuntimeEnvironment(userDataPath, environmentId)
}
