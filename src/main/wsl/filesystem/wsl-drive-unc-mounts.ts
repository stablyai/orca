/**
 * Which `/mnt/<letter>` folders really are Windows drives in a distro. A distro can mount anything
 * there, so a UNC path converts only when the distro's own mountinfo shows that same drive folder.
 */
import { posix } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { runProcess } from '@orca/process-host'
import { buildPosixStdoutFence } from '#shared/shell/launch/posix-stdout-fence'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { buildWslExecArgs } from '#shared/shell/wsl/wsl-login-shell-command'
import {
  NATIVE_FILE_DROP_MAX_PATHS,
  validateNativeFileDropPaths
} from '#shared/file-import/native-file-drop'
import { WslDistroNameSchema } from '#shared/remote-runtime/host-catalog/wsl-host-deployment-link'
import {
  fromWindowsWslNameChars,
  toWindowsWslDrivePath,
  toWindowsWslNameChars,
  windowsDrivePathToLinux,
  wslUncPathToLinux
} from '#shared/file-access/wsl-paths'
import {
  decodeMountInfoField,
  parseWindowsDriveMountInfoWithNested,
  type WindowsDriveMount
} from './wsl-guest-drive-mountinfo'
import { resolveWslInteropSpawnCwdAsync } from '../execution/wsl-interop-spawn-directory'
import { resolveWslExecutablePathAsync } from '../execution/wsl-executable-path'
import { readWslDistroRunningState } from '../discovery/wsl-background-distro-gate'
import { wslDrivePathUnderRoots } from './wsl-automount-roots'
import { signalWslDistroLaunched } from '../discovery/wsl-distro-launch-signal'

const READ_TIMEOUT_MS = 10_000
const READ_MOUNTS = 'cat /proc/self/mountinfo'

/** Read inside the distro: WSL denies Windows the UNC spelling of its drive folders. Null when unreadable. */
export async function readWslDistroDriveMounts(
  distro: string
): Promise<WindowsDriveMount[] | null> {
  const mountInfo = await readInDistro(distro, READ_MOUNTS)
  return mountInfo === null ? null : parseWindowsDriveMountInfoWithNested(mountInfo)
}

async function readInDistro(
  distro: string,
  command: string,
  drop?: { deadline: number; input?: string }
): Promise<string | null> {
  const fence = buildPosixStdoutFence(command, 'WSL')
  const [program, cwd] = await Promise.all([
    resolveWslExecutablePathAsync(),
    resolveWslInteropSpawnCwdAsync()
  ])
  if (
    drop &&
    (await readWslDistroRunningState(distro, { startedAfter: performance.now() })) !== 'running'
  ) {
    return null
  }
  const timeoutMs = drop ? Math.ceil(drop.deadline - performance.now()) : READ_TIMEOUT_MS
  if (timeoutMs <= 0) {
    return null
  }
  const result = await runProcess({
    program,
    args: buildWslExecArgs(distro, ['sh', '-c', fence.command]),
    env: { ...process.env, WSL_UTF8: '1' },
    input: drop?.input,
    cwd,
    timeoutMs,
    maxOutputBytes: 1_048_576
  })
  signalWslDistroLaunched(distro)
  return result.timedOut || result.stdoutTruncated || result.code !== 0
    ? null
    : fence.readStdout(result.stdout)
}

/** The same from a distro seen running just now, else why not; never starts it. Throws when unreadable. */
export async function readRunningDistroDriveMounts(
  distro: string
): Promise<WindowsDriveMount[] | 'stopped' | 'unverifiable'> {
  const state = await readWslDistroRunningState(distro, { startedAfter: performance.now() })
  if (state !== 'running') {
    return state
  }
  const mounts = await readWslDistroDriveMounts(distro)
  if (mounts === null) {
    throw new Error('wsl_drive_mounts_unreadable')
  }
  return mounts
}

const MISSING = 'missing'

/** `own`: the distro has a folder of its own there. `not-own`: nothing, or the drive's folder. */
export type DistroFolderAnswer = 'own' | 'not-own' | 'unknown'

/**
 * Whether what a distro seen running has at `linuxPath` is its own or the drive folder `drivePath`.
 * Never starts the distro, and asks only when no mount of the drive answers.
 */
export async function askDistroFolder(
  distro: string,
  linuxPath: string,
  drivePath: string,
  mounts: readonly WindowsDriveMount[]
): Promise<DistroFolderAnswer> {
  if (linuxPathIsWindowsDriveFolder(linuxPath, drivePath, mounts)) {
    return 'not-own'
  }
  if (
    (await readWslDistroRunningState(distro, { startedAfter: performance.now() })) !== 'running'
  ) {
    throw new Error('wsl_drive_mounts_unreadable')
  }
  // `-e` is also false behind a folder that can't be entered: only an enterable parent proves it missing.
  const found = await readInDistro(
    distro,
    [
      `path=${quotePosixShell(linuxPath)}`,
      'near=$path',
      'while [ ! -e "$near" ] && [ ! -L "$near" ]; do near=${near%/*}; near=${near:-/}; done',
      'if [ "$near" = "$path" ]; then cd -- "$path" && pwd -P',
      `elif [ -d "$near" ] && [ -x "$near" ]; then echo ${MISSING}`,
      'else false; fi'
    ].join('\n')
  )
  const folder = found?.trim()
  if (folder === MISSING) {
    return 'not-own'
  }
  if (!folder?.startsWith('/')) {
    return 'unknown'
  }
  return linuxPathIsWindowsDriveFolder(folder, drivePath, mounts) ? 'not-own' : 'own'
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
  const drivePath = mountedDrivePathOf(linuxPath, mounts)
  return (
    drivePath !== null &&
    normalizeRuntimePathForComparison(drivePath) === normalizeRuntimePathForComparison(windowsPath)
  )
}

/** Where Windows has a path the distro names; null for one of the distro's own. */
export function windowsDrivePathOf(
  linuxPath: string,
  mounts: readonly WindowsDriveMount[]
): string | null {
  const path = normalizeLinuxPath(linuxPath)
  if (mountOver(path, mounts)) {
    return mountedDrivePathOf(path, mounts)
  }
  // A drive plugged in or out since the distro started belongs where the mounted ones are.
  const root = reportedRoots(mounts).find((prefix) => /^[a-z](\/|$)/.test(pathUnder(path, prefix)))
  const drivePath = root ? wslDrivePathUnderRoots(toWindowsWslNameChars(path), [root]) : null
  const isMountedElsewhere = mounts.some(
    ({ windowsRoot }) => windowsRoot !== null && drivePath?.startsWith(windowsRoot)
  )
  return isMountedElsewhere ? null : drivePath
}

/** Where the distro has a Windows path, or would with its drive mounted; null when that can't be told. */
export function linuxPathOf(
  windowsPath: string,
  mounts: readonly WindowsDriveMount[]
): string | null {
  const drive = windowsPath.slice(0, 3).toUpperCase()
  const tail = fromWindowsWslNameChars(windowsPath.slice(3).replaceAll('\\', '/'))
  const mountPoints = mounts
    .filter(({ windowsRoot }) => windowsRoot === drive)
    .map(({ mountPoint }) => mountPoint)
  const expected = reportedRoots(mounts).map((root) => `${root}${drive[0].toLowerCase()}`)
  const candidates = mountPoints.length > 0 ? mountPoints : expected
  return (
    candidates
      .map((mountPoint) => `${mountPoint}/${tail}`)
      .find(
        (path) =>
          mountPoints.length === 0 || linuxPathIsWindowsDriveFolder(path, windowsPath, mounts)
      ) ?? null
  )
}

/** The folders the distro mounts drives in by letter, such as `/mnt/` or `/`. */
function reportedRoots(mounts: readonly WindowsDriveMount[]): string[] {
  return mounts.flatMap(({ mountPoint, windowsRoot }) =>
    windowsRoot !== null && mountPoint.endsWith(`/${windowsRoot[0].toLowerCase()}`)
      ? [mountPoint.slice(0, -1)]
      : []
  )
}

const pathUnder = (path: string, prefix: string): string =>
  path.startsWith(prefix) ? path.slice(prefix.length) : ''

const normalizeLinuxPath = (path: string): string => posix.normalize(path).replace(/(.)\/+$/, '$1')

// Linux paths are case-sensitive: a real /mnt/C directory is not the /mnt/c drive mount.
const mountOver = (
  path: string,
  mounts: readonly WindowsDriveMount[]
): WindowsDriveMount | undefined =>
  mounts
    .filter(({ mountPoint }) => path === mountPoint || path.startsWith(`${mountPoint}/`))
    .sort((a, b) => b.mountPoint.length - a.mountPoint.length)[0]

function mountedDrivePathOf(
  linuxPath: string,
  mounts: readonly WindowsDriveMount[]
): string | null {
  const path = normalizeLinuxPath(linuxPath)
  const mount = mountOver(path, mounts)
  if (!mount?.windowsRoot) {
    return null
  }
  // A `\` is part of a Linux name, so it is encoded with the other characters Windows can't hold.
  const tail = toWindowsWslNameChars(
    path.slice(mount.mountPoint.length).replace(/^\/+/, '')
  ).replace(/\//g, '\\')
  return `${mount.windowsRoot}${tail}`
}

const pendingMounts = new Map<string | symbol, Promise<string | null>>()

// Keep file names out of the command line. One flag per input line, then the mount
// table from the same process. A readable file alone could be on a Linux overmount.
const READ_ATTACHMENTS = [
  'while IFS= read -r file; do',
  '  if [ -f "$file" ] && [ -r "$file" ]; then printf 1; else printf 0; fi',
  'done',
  'echo',
  READ_MOUNTS
].join('\n')

function driveAttachmentPath(path: string): string | null {
  const linux = windowsDrivePathToLinux(path)
  // Filtering mountinfo and checking the path must see identical ancestors.
  if (
    !linux ||
    /[\r\n]/.test(linux) ||
    linux.includes('\0') ||
    normalizeLinuxPath(linux) !== linux
  ) {
    return null
  }
  return linux
}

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
  const documents = paths.map(driveAttachmentPath)
  const input = documents.some(Boolean) ? `${documents.join('\n')}\n` : undefined
  // The mount table can be shared. Readability flags belong to this exact batch.
  const key = input ? Symbol() : name.data.toLowerCase()
  let reading = pendingMounts.get(key)
  if (!reading) {
    if (pendingMounts.size >= 2) {
      return result
    }
    const deadline = performance.now() + READ_TIMEOUT_MS
    reading = readInDistro(name.data, input ? READ_ATTACHMENTS : READ_MOUNTS, {
      deadline,
      input
    }).finally(() => pendingMounts.delete(key))
    pendingMounts.set(key, reading)
  }
  const info = await reading
  if (!info) {
    return result
  }
  const flags = input ? info.slice(0, info.indexOf('\n')).trimEnd() : ''
  if (input && (flags.length !== paths.length || !/^[01]+$/.test(flags))) {
    return result
  }
  const mounts = await mountsCoveringPaths(
    info,
    paths.map((path, i) => documents[i] ?? path)
  )
  for (const [index, path] of paths.entries()) {
    const linux = documents[index]
    if (linux) {
      if (flags[index] === '1' && linuxPathIsWindowsDriveFolder(linux, path, mounts)) {
        result[path] = linux
      }
    } else {
      const drive = toWindowsWslDrivePath(path)
      if (drive && linuxPathIsWindowsDriveFolder(path, drive, mounts)) {
        result[path] = drive
      }
    }
  }
  return result
}
