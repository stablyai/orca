import type { DaemonClient } from '../../transport/client/daemon-client'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { isWslShellName } from '../../../../shared/shell/launch/local-windows-terminal-runtime'

/** A daemon kept running across an update ignores `requireWslCwd` and would open in $HOME. */
export async function assertDaemonEnforcesWslCwd(
  client: Pick<DaemonClient, 'ensureConnected' | 'getDaemonIdentity'>,
  spawn: { attachOnly?: boolean; wslDistro?: string | null; opts: PtySpawnOptions },
  shell: string | undefined
): Promise<void> {
  const inWsl = spawn.wslDistro || isWslShellName(shell ?? spawn.opts.shellOverride)
  if (spawn.attachOnly || !spawn.opts.requireWslCwd || !inWsl) {
    return
  }
  await client.ensureConnected()
  if (!client.getDaemonIdentity()?.requireWslCwd) {
    throw new Error('This terminal daemon cannot enforce the automation folder in WSL.')
  }
}
