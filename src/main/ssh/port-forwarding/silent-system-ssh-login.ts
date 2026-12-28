import type { SshConnection } from '../connection/ssh-connection'
import { spawnTrackedSystemSshChannel } from '../connection/channels/ssh-connection-session-channels'
import { waitForSystemSshProbe } from '../connection/ssh-system-ssh-probe'
import { findSystemSshAsync } from '../system-transport/system-ssh-binary'
import { silentSystemSshForwardBuildArgsOptions } from './system-ssh-port-forward-provider'

/** Whether the host still accepts this connection's login without asking; success also renews a shared login. */
export async function acceptsSilentSystemSshLogin(conn: SshConnection): Promise<boolean> {
  const target = conn.getTarget()
  const generation = conn.getConnectGeneration()
  const options = silentSystemSshForwardBuildArgsOptions(conn)
  // Resolved here because the spawn would look it up with sync fs calls on every redial.
  const sshPath = options.sshPath ?? (await findSystemSshAsync())
  if (!sshPath) {
    return false
  }
  const isCurrentAttempt = (): boolean =>
    conn.getConnectGeneration() === generation && conn.getState().status === 'connected'
  try {
    const channel = spawnTrackedSystemSshChannel(
      {
        target,
        isDisposed: () => !isCurrentAttempt(),
        systemSshBuildArgsOptions: () => ({ ...options, sshPath }),
        systemCommandChannels: new Set()
      },
      'echo ORCA-SYSTEM-SSH-OK',
      { wrapCommand: false, closeStdin: true }
    )
    await waitForSystemSshProbe(channel, {
      target,
      resolvedConfig: () => null,
      isCurrentAttempt,
      onConnected: () => {},
      untrackChannel: () => {}
    })
    return true
  } catch {
    return false
  }
}
