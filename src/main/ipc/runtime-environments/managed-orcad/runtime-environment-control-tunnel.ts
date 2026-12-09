import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getRuntimeSshAccess } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getSshConnectionManager } from '../../../ssh/targets/ssh-target-registry'
import { resolveManagedRuntimeEnvironment } from './runtime-environment-managed-tunnel'

/** When one outage's re-arms may start, counted from the last re-arm (or from when the control
 *  socket first found SSH given up): six reconnect ladders over about two hours. After that, as
 *  before, only wake, network return or the user's Connect redials the host. */
const SSH_REARM_DELAYS_MS = [60_000, 120_000, 300_000, 600_000, 1_800_000, 3_600_000]

/** SSH target id → re-arms spent in its current outage, and when the last one (or the outage) began. */
const rearmsByTarget = new Map<string, { spent: number; at: number }>()

/**
 * Before a control socket dials a server reached over an SSH tunnel: over a live SSH connection,
 * rebuild a forward left from before a reconnect; once SSH's reconnect ladder has given up, re-arm
 * it a bounded number of times. A verified server's status owner stops probing, so until wake or
 * network return nothing else would do either.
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
  if (status === 'connected') {
    rearmsByTarget.delete(targetId)
    // Reuses the live connection, so no sign-in starts here.
    await resolveManagedRuntimeEnvironment(userDataPath, environmentId)
    return
  }
  // Every other state is SSH's own: a dial under way, a sign-in or error left for the user, or a
  // host not connected yet, which its status owner still probes.
  if (!connection || status !== 'reconnection-failed') {
    return
  }
  const now = Date.now()
  const outage = rearmsByTarget.get(targetId) ?? { spent: 0, at: now }
  rearmsByTarget.set(targetId, outage)
  const delayMs = SSH_REARM_DELAYS_MS[outage.spent]
  if (delayMs === undefined || now - outage.at < delayMs) {
    return
  }
  // The same fresh budget wake and network return give; it keeps the connection, so remote
  // terminals can reattach.
  if (connection.retryAfterNetworkReturn(now)) {
    outage.spent += 1
    outage.at = now
  }
}
