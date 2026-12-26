/**
 * Which `/mnt/<letter>` folders really are Windows drives in a distro. A distro can mount anything
 * there, so a UNC path converts only when the distro's own mountinfo shows that same drive folder.
 */
import { posix } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import { buildPosixStdoutFence } from '../../../shared/shell/launch/posix-stdout-fence'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-login-shell-command'
import {
  NATIVE_FILE_DROP_MAX_PATHS,
  validateNativeFileDropPaths
} from '../../../shared/file-import/native-file-drop'
import { WslDistroNameSchema } from '../../../shared/remote-runtime/host-catalog/wsl-host-deployment-link'
import { isWslDistroRunningForBackgroundWork } from '../discovery/wsl-background-distro-gate'
import {
  toWindowsWslDrivePath,
  toWindowsWslNameChars,
  wslUncPathToLinux
} from '../../../shared/file-access/wsl-paths'
import {
  decodeMountInfoField,
  parseWindowsDriveMountInfoWithNested,
  type WindowsDriveMount
} from './wsl-guest-drive-mountinfo'
import { resolveWslInteropSpawnCwdAsync } from '../execution/wsl-interop-spawn-directory'
import { resolveWslExecutablePathAsync } from '../execution/wsl-executable-path'
import { signalWslDistroLaunched } from '../discovery/wsl-distro-launch-signal'

const READ_TIMEOUT_MS = 10_000

/** Read inside the distro: WSL denies Windows the UNC spelling of its drive folders. Null when unreadable. */
async function readMountInfo(distro: string, deadline?: number): Promise<string | null> {
  const fence = buildPosixStdoutFence('cat /proc/self/mountinfo', 'WSL')
  const [program, cwd] = await Promise.all([
    resolveWslExecutablePathAsync(),
    resolveWslInteropSpawnCwdAsync()
  ])
  const timeoutMs =
    deadline === undefined ? READ_TIMEOUT_MS : Math.ceil(deadline - performance.now())
  if (timeoutMs <= 0) {
    return null
  }
  const result = await runProcess({
    program,
    args: buildWslExecArgs(distro, ['sh', '-c', fence.command]),
    env: { ...process.env, WSL_UTF8: '1' },
    cwd,
    timeoutMs,
    maxOutputBytes: 1_048_576
  })
  signalWslDistroLaunched(distro)
  return result.timedOut || result.stdoutTruncated || result.code !== 0
    ? null
    : fence.readStdout(result.stdout)
}

export async function readWslDistroDriveMounts(
  distro: string
): Promise<WindowsDriveMount[] | null> {
  const mountInfo = await readMountInfo(distro)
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

const pendingMounts = new Map<string, Promise<string | null>>()

// Keep every ancestor, including overmounts, but skip unrelated container mounts before parsing.
async function mountsCoveringPaths(info: string, paths: string[]): Promise<WindowsDriveMount[]> {
  const lines: string[] = []
  let start = performance.now()
  for (const line of info.split('\n')) {
    if (performance.now() - start > 4) {
      await setImmediate()
      start = performance.now()
    }
    if (!line.includes(' /mnt')) {
      continue
    }
    const point = decodeMountInfoField(line.split(/ +/, 5)[4] ?? '')
    const prefix = `${point}/`
    if (point && paths.some((path) => path === point || path.startsWith(prefix))) {
      lines.push(line)
    }
  }
  return parseWindowsDriveMountInfoWithNested(lines.join('\n'))
}

/** A drop needs one fresh mount table, never a wsl.exe per file or a cached answer after remount. */
export async function resolveWslDriveMountPaths(
  distro: unknown,
  paths: unknown
): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  const name = WslDistroNameSchema.safeParse(distro)
  if (
    process.platform !== 'win32' ||
    !name.success ||
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > NATIVE_FILE_DROP_MAX_PATHS ||
    !paths.every((path): path is string => typeof path === 'string') ||
    validateNativeFileDropPaths(paths).status !== 'accepted'
  ) {
    return result
  }
  const key = name.data.toLowerCase()
  let reading = pendingMounts.get(key)
  if (!reading) {
    if (pendingMounts.size >= 2) {
      return result
    }
    const deadline = performance.now() + READ_TIMEOUT_MS
    reading = isWslDistroRunningForBackgroundWork(name.data)
      .then((running) => (running ? readMountInfo(name.data, deadline) : null))
      .finally(() => pendingMounts.delete(key))
    pendingMounts.set(key, reading)
  }
  const info = await reading
  if (info) {
    const mounts = await mountsCoveringPaths(info, paths)
    for (const path of paths) {
      const drive = toWindowsWslDrivePath(path)
      if (drive && linuxPathIsWindowsDriveFolder(path, drive, mounts)) {
        result[path] = drive
      }
    }
  }
  return result
}
