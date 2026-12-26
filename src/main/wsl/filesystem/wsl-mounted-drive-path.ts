import { posix, win32 } from 'node:path'
import { runProcess } from '@orca/process-host'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-login-shell-command'
import { resolveWslExecutablePathAsync } from '../execution/wsl-executable-path'
import { resolveWslInteropSpawnCwdAsync } from '../execution/wsl-interop-spawn-directory'
import { isWslDistroRunningForBackgroundWork } from '../discovery/wsl-background-distro-gate'

// The automount root is configurable, but every drive under it is one letter.
const MAY_BE_ON_A_DRIVE = /\/[a-z](?:\/|$)/i

/**
 * The Windows path of a Linux path on a drive `distro` mounts, as the distro itself maps it: with
 * automount off, `/mnt/c` is an ordinary Linux folder. Null when it isn't on one, and for a stopped
 * distro, which this never starts. A link gives the path of its target.
 */
export async function wslMountedDrivePath(
  linuxPath: string,
  distro: string
): Promise<string | null> {
  if (!MAY_BE_ON_A_DRIVE.test(linuxPath) || !(await isWslDistroRunningForBackgroundWork(distro))) {
    return null
  }
  const answer = await runProcess({
    program: await resolveWslExecutablePathAsync(),
    args: buildWslExecArgs(distro, ['wslpath', '-w', linuxPath]),
    cwd: await resolveWslInteropSpawnCwdAsync(),
    timeoutMs: 5_000
  }).catch(() => null)
  const windowsPath = answer?.code === 0 ? answer.stdout.replace(/\r?\n$/, '') : ''
  return /^[A-Za-z]:\\/.test(windowsPath) ? windowsPath : null
}

// Windows reads these in a name as something else, so the joined path could be another file.
const NOT_A_WINDOWS_NAME = /[\\:*?"<>|]|[. ]$/

/** Like `wslMountedDrivePath`, but a link keeps its own path, for a file manager to select it. */
export async function wslMountedDriveEntryPath(
  linuxPath: string,
  distro: string
): Promise<string | null> {
  const name = posix.basename(linuxPath)
  if (NOT_A_WINDOWS_NAME.test(name)) {
    return null
  }
  const folder = await wslMountedDrivePath(posix.dirname(linuxPath), distro)
  return folder ? win32.join(folder, name) : null
}
