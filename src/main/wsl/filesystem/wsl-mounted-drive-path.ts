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
 * distro, which this never starts.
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
