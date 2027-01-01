import type { OrcadHostTransport } from '../orcad-host-transport'
import { startInstallLockHolder, type InstallLockHolder } from './remote-install-lock-holder'
import {
  installLockFenceStatement,
  installLockReleaseGate
} from './remote-install-lock-holder-commands'
import {
  joinRemotePath,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'
import { RELAY_INSTALL_LOCK_NAME } from '#shared/remote-runtime/relay/relay-install-lock-name'

/** WSL: back the lock with a guest kernel lock so a contender can prove this install gone, and
 * fence every install command on it. Null: neither, only the plain lock. */
export async function holdInstallLock(
  options: {
    conn: OrcadHostTransport
    host: RemoteHostPlatform
    localWslHost?: boolean
    signal?: AbortSignal
  },
  remoteDir: string,
  owner: { fileName: string; token: string }
): Promise<{
  holder: InstallLockHolder | null
  conn: OrcadHostTransport
  signal: AbortSignal | undefined
  releaseGate: string
  holderLost?: AbortSignal
} | null> {
  const withFence = options.conn.withCommandFence
  if (!options.localWslHost || !withFence || options.host.os === 'win32') {
    return null
  }
  const lockDir = joinRemotePath(options.host, remoteDir, RELAY_INSTALL_LOCK_NAME)
  const started = await startInstallLockHolder(options.conn, lockDir, owner, options.signal)
  const fenced = {
    conn: withFence.call(options.conn, installLockFenceStatement(lockDir, owner)),
    releaseGate: installLockReleaseGate(lockDir, owner)
  }
  const { holder } = started
  if (!holder) {
    // No confirmed holder: the lock keeps the age rules, and the fence still catches a takeover.
    return started.fenceable ? { ...fenced, holder: null, signal: options.signal } : null
  }
  // A holder lost mid-install ends this install: its lock is now reclaimable.
  const lost = new AbortController()
  void holder.lost.then(() => lost.abort(new Error('The install lock holder exited.')))
  return {
    ...fenced,
    holder,
    holderLost: lost.signal,
    signal: options.signal ? AbortSignal.any([options.signal, lost.signal]) : lost.signal
  }
}
