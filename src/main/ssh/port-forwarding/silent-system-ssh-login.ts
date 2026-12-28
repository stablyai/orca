import type { SshConnection } from '../connection/ssh-connection'
import { trackSshConnectionChannelLifetime } from '../connection/channels/ssh-connection-channel-lifetime'
import { waitForSystemSshProbe } from '../connection/ssh-system-ssh-probe'
import { spawnSystemSshCommand } from '../system-transport/system-ssh-command'
import { silentSystemSshForwardBuildArgsOptions } from './system-ssh-port-forward-provider'

/** Whether the host still accepts this connection's login without asking; success also renews a shared login. */
export async function acceptsSilentSystemSshLogin(conn: SshConnection): Promise<boolean> {
  const generation = conn.getConnectGeneration()
  try {
    const channel = spawnSystemSshCommand(conn.getTarget(), 'echo ORCA-SYSTEM-SSH-OK', {
      ...silentSystemSshForwardBuildArgsOptions(conn),
      wrapCommand: false,
      closeStdin: true
    })
    trackSshConnectionChannelLifetime(channel)
    await waitForSystemSshProbe(channel, {
      target: conn.getTarget(),
      resolvedConfig: () => null,
      isCurrentAttempt: () =>
        conn.getConnectGeneration() === generation && conn.getState().status === 'connected',
      onConnected: () => {},
      untrackChannel: () => {}
    })
    return true
  } catch {
    return false
  }
}
