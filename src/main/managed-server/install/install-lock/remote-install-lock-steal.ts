import { execHostCommand } from '../../../ssh/remote-exec/remote-host-exec'
import {
  isWindowsRemoteHost,
  remoteDirname,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'
import {
  posixStealInstallLockCommand,
  WINDOWS_INSTALL_LOCK_STALE,
  windowsInstallLockStaleProbeCommand,
  windowsStealInstallLockScript,
  type InstallLockOwnerFile
} from './remote-install-lock-commands'
import type { InstallLockExitedOwner } from './remote-install-lock-exited-owner'
import type { InstallLockHolderExit } from './remote-install-lock-holder-commands'
import type { RemoteInstallTransport } from '../remote-install-transport'
import { runWindowsScriptFile } from '../remote-windows-script-file'

/** Answers BUSY, or a reason ending in OK once the stale lock is ours. */
export async function stealInstallLock(
  conn: RemoteInstallTransport,
  host: RemoteHostPlatform,
  lockDir: string,
  staleAfterSeconds: number,
  options?: {
    owner?: InstallLockOwnerFile
    exitedOwner?: InstallLockExitedOwner
    /** POSIX only: a flock-backed lock generation whose holder a probe found gone. */
    exitedHolder?: InstallLockHolderExit
    signal?: AbortSignal
  }
): Promise<string> {
  const { owner, exitedOwner, exitedHolder, signal } = options ?? {}
  if (!isWindowsRemoteHost(host)) {
    return execHostCommand(
      conn,
      host,
      posixStealInstallLockCommand(
        host,
        lockDir,
        staleAfterSeconds,
        owner,
        exitedOwner,
        exitedHolder
      ),
      { signal }
    )
  }
  const probe = await execHostCommand(
    conn,
    host,
    windowsInstallLockStaleProbeCommand(lockDir, staleAfterSeconds, exitedOwner),
    { signal }
  )
  if (probe.trim().split(/\r?\n/u).at(-1)?.trim() !== WINDOWS_INSTALL_LOCK_STALE) {
    return 'BUSY'
  }
  return runWindowsScriptFile(
    conn,
    host,
    windowsStealInstallLockScript(lockDir, staleAfterSeconds, owner, exitedOwner),
    remoteDirname(lockDir, host),
    { signal }
  )
}
