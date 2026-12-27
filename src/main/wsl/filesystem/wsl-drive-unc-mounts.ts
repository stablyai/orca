/**
 * Which `/mnt/<letter>` folders really are Windows drives in a distro. A distro can mount anything
 * there, so a UNC path converts only when the distro's own mountinfo shows that same drive folder.
 */
import { posix } from 'node:path'
import { runProcess } from '@orca/process-host'
import { buildPosixStdoutFence } from '../../../shared/shell/launch/posix-stdout-fence'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-login-shell-command'
import { toWindowsWslNameChars, wslUncPathToLinux } from '../../../shared/file-access/wsl-paths'
import {
  parseWindowsDriveMountInfoWithNested,
  type WindowsDriveMount
} from './wsl-guest-drive-mountinfo'
import { resolveWslInteropSpawnCwd } from '../execution/wsl-interop-spawn-directory'
import { resolveWslExecutablePath } from '../execution/wsl-executable-path'
import { signalWslDistroLaunched } from '../discovery/wsl-distro-launch-signal'

const READ_TIMEOUT_MS = 10_000

/** Read inside the distro: WSL denies Windows the UNC spelling of its drive folders. Null when unreadable. */
export async function readWslDistroDriveMounts(
  distro: string
): Promise<WindowsDriveMount[] | null> {
  const fence = buildPosixStdoutFence('cat /proc/self/mountinfo', 'WSL')
  const result = await runProcess({
    program: resolveWslExecutablePath(),
    args: buildWslExecArgs(distro, ['sh', '-c', fence.command]),
    env: { ...process.env, WSL_UTF8: '1' },
    cwd: resolveWslInteropSpawnCwd(),
    timeoutMs: READ_TIMEOUT_MS,
    maxOutputBytes: 1_048_576
  })
  signalWslDistroLaunched(distro)
  const mountInfo = result.timedOut || result.code !== 0 ? null : fence.readStdout(result.stdout)
  return mountInfo === null ? null : parseWindowsDriveMountInfoWithNested(mountInfo)
}

/** True when the innermost mount holding `path`'s folder is the whole drive `windowsPath` names. */
export function wslUncPathIsWindowsDriveFolder(
  path: string,
  distro: string,
  windowsPath: string,
  mounts: readonly WindowsDriveMount[]
): boolean {
  const linux = wslUncPathToLinux(path, distro)
  return linux !== null && linuxPathIsWindowsDriveFolder(linux, windowsPath, mounts)
}

/** `wslUncPathIsWindowsDriveFolder` for a path as the distro spells it. */
export function linuxPathIsWindowsDriveFolder(
  linuxPath: string,
  windowsPath: string,
  mounts: readonly WindowsDriveMount[]
): boolean {
  const normalized = posix.normalize(linuxPath).replace(/(.)\/+$/, '$1')
  // Linux paths are case-sensitive: a real /mnt/C directory is not the /mnt/c drive mount.
  const mount = mounts
    .filter(
      ({ mountPoint }) => normalized === mountPoint || normalized.startsWith(`${mountPoint}/`)
    )
    .sort((a, b) => b.mountPoint.length - a.mountPoint.length)[0]
  if (!mount?.windowsRoot) {
    return false
  }
  // A `\` is part of a Linux name, so it is encoded with the other characters Windows can't hold.
  const tail = toWindowsWslNameChars(
    normalized.slice(mount.mountPoint.length).replace(/^\/+/, '')
  ).replace(/\//g, '\\')
  return (
    normalizeRuntimePathForComparison(`${mount.windowsRoot}${tail}`) ===
    normalizeRuntimePathForComparison(windowsPath)
  )
}
