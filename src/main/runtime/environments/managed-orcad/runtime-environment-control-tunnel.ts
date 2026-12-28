import { isRuntimeOwnedSshTargetId } from '#shared/execution-host/execution-host'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { getRuntimeSshAccess } from '#shared/remote-runtime/host-catalog/runtime-environments'
import {
  getSshConnectionManager,
  getSshTargetRegistryStore
} from '../../../ssh/targets/ssh-target-registry'
import { runOverLiveSshConnection } from '../../../ssh/connection/ssh-connection-reuse-scope'
import { hasLiveSharedLogin } from '../../../ssh/port-forwarding/system-ssh-port-forward-provider'
import {
  isSshRearmDue,
  recordSshRearm
} from '../../../ssh/connection/reconnect/ssh-reconnect-rearm-budget'
import { resolveManagedRuntimeEnvironment } from './runtime-environment-managed-tunnel'

/**
 * Before a control socket dials a server reached over an SSH tunnel: over a live SSH connection,
 * rebuild a forward left from before a reconnect; once SSH's reconnect ladder has given up, re-arm
 * it, at most hourly once the outage is long. A verified server's status owner stops probing, so
 * until wake or network return nothing else would do either.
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
  const targetId = access.sshTargetId
  const connection = getSshConnectionManager()?.getConnection(targetId)
  const status = connection?.getState().status
  if (connection && status === 'connected') {
    // System SSH reads connected after its shared login died; a new login could prompt, so it waits for a user request.
    if (connection.usesSystemSshTransport() && !(await hasLiveSharedLogin(connection))) {
      return
    }
    // Only this connection: should SSH drop it meanwhile, its reconnect stays SSH's rather than
    // being replaced by a fresh dial.
    await runOverLiveSshConnection(targetId, connection, () =>
      resolveManagedRuntimeEnvironment(userDataPath, environmentId, { redeployStopped: false })
    )
    return
  }
  // Every other state is SSH's own: a dial under way, a sign-in or error left for the user, or a
  // host not connected yet, which its status owner still probes.
  if (!connection || status !== 'reconnection-failed') {
    return
  }
  // A recipe VM's given-up ladder is what lets opening its workspace run the recipe's resume.
  if (isRuntimeOwnedSshTargetId(targetId)) {
    return
  }
  // With no sign-in to replay, a host that is back would open a prompt nobody asked for.
  if (
    getSshTargetRegistryStore()?.getTarget(targetId)?.lastRequiredPassphrase &&
    !connection.hasCachedCredential()
  ) {
    return
  }
  const now = Date.now()
  // The same fresh budget wake and network return give; it keeps the connection, so remote
  // terminals can reattach. SSH connecting resets the outage's count (ssh-connection-state-callbacks).
  if (isSshRearmDue(targetId, now) && connection.retryAfterNetworkReturn(now)) {
    recordSshRearm(targetId, now)
  }
}
