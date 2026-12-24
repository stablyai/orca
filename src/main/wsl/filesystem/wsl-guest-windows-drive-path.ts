// WSL-host orcad must ignore Windows CLI shims; identify mounts by type because the automount root is configurable.
import { existsSync, readFileSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { resolveCliCommand } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  resolveCliCommandAsync,
  type AsyncResolveCommandOptions
} from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'

const WINDOWS_DRIVE_MOUNT_TYPES = new Set(['drvfs', '9p', 'virtiofs'])

import { ORCAD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

let cachedGuestMounts: readonly string[] | null = null

// The Windows-copy check stats every drive-mounted PATH entry (~50 ms cold); reuse a recent verdict.
const WINDOWS_COPY_VERDICT_TTL_MS = 30_000
// Launch envs can vary PATH; bound what a long-lived host keeps.
const WINDOWS_COPY_VERDICT_LIMIT = 32
type WindowsCopyVerdict = { windowsOnly: boolean; checkedAt: number }
let windowsCopyVerdicts = new WeakMap<typeof resolveCliCommand, Map<string, WindowsCopyVerdict>>()

export function isWslGuestProcess(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  interopRegistered: () => boolean = () => existsSync('/proc/sys/fs/binfmt_misc/WSLInterop')
): boolean {
  if (platform !== 'linux') {
    return false
  }
  return Boolean(env.WSL_DISTRO_NAME?.trim() || env.WSL_INTEROP?.trim()) || interopRegistered()
}

export async function isWslGuestProcessAsync(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  if (platform !== 'linux') {
    return false
  }
  if (env.WSL_DISTRO_NAME?.trim() || env.WSL_INTEROP?.trim()) {
    return true
  }
  return access('/proc/sys/fs/binfmt_misc/WSLInterop').then(
    () => true,
    () => false
  )
}

export function isWslHostOrcadProcess(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  interopRegistered?: () => boolean
): boolean {
  return env[ORCAD_WSL_HOST_ENV] === '1' && isWslGuestProcess(env, platform, interopRegistered)
}

export async function isWslHostOrcadProcessAsync(): Promise<boolean> {
  return process.env[ORCAD_WSL_HOST_ENV] === '1' && (await isWslGuestProcessAsync())
}

/** Decode /proc/mounts octal escapes, including whitespace and backslashes. */
function decodeMountField(field: string): string {
  return field.replace(/\\([0-7]{3})/g, (_match, octal: string) =>
    String.fromCharCode(Number.parseInt(octal, 8))
  )
}

export function parseWindowsDriveMountPoints(procMounts: string): string[] {
  const mounts: string[] = []
  for (const line of procMounts.split('\n')) {
    const [, mountPoint, type] = line.trim().split(/\s+/)
    const decoded = mountPoint ? decodeMountField(mountPoint).replace(/\/+$/, '') : ''
    // Root would match every PATH entry and cannot be a Windows drive mount.
    if (decoded && type && WINDOWS_DRIVE_MOUNT_TYPES.has(type)) {
      mounts.push(decoded)
    }
  }
  return mounts
}

export function isUnderWindowsDriveMount(dir: string, mounts: readonly string[]): boolean {
  return mounts.some((mount) => dir === mount || dir.startsWith(`${mount}/`))
}

export function withoutWindowsDriveMountDirs(pathValue: string, mounts: readonly string[]): string {
  if (mounts.length === 0) {
    return pathValue
  }
  return pathValue
    .split(':')
    .filter((dir) => !isUnderWindowsDriveMount(dir.replace(/\/+$/, ''), mounts))
    .join(':')
}

export function readGuestWindowsDriveMounts(): readonly string[] {
  if (cachedGuestMounts) {
    return cachedGuestMounts
  }
  let mounts: string[] = []
  if (isWslHostOrcadProcess()) {
    try {
      mounts = parseWindowsDriveMountPoints(readFileSync('/proc/mounts', 'utf8'))
    } catch {
      // Unreadable: keep PATH as is rather than guess which entries are Windows drives.
    }
  }
  cachedGuestMounts = mounts
  return mounts
}

export async function readGuestWindowsDriveMountsAsync(): Promise<readonly string[]> {
  if (cachedGuestMounts) {
    return cachedGuestMounts
  }
  let mounts: string[] = []
  if (await isWslHostOrcadProcessAsync()) {
    try {
      mounts = parseWindowsDriveMountPoints(await readFile('/proc/mounts', 'utf8'))
    } catch {
      // Unreadable: keep PATH as is rather than guess which entries are Windows drives.
    }
  }
  cachedGuestMounts = mounts
  return mounts
}

/** Keep CLI launches consistent with detection by removing Windows drive PATH entries only in WSL-host orcad. */
export function guestNativePathEnv(
  pathEnv: string | null | undefined,
  mounts: readonly string[] = readGuestWindowsDriveMounts()
): string | null | undefined {
  if (mounts.length === 0) {
    return pathEnv
  }
  const value = pathEnv ?? process.env.PATH ?? null
  return value === null ? null : withoutWindowsDriveMountDirs(value, mounts)
}

/** A one-shot agent child's env on a WSL-host orcad: its PATH lookup can't reach a Windows shim. */
export function guestNativeSpawnEnv(
  env: NodeJS.ProcessEnv,
  mounts: readonly string[] = readGuestWindowsDriveMounts()
): NodeJS.ProcessEnv {
  if (mounts.length === 0) {
    return env
  }
  const pathEnv = guestNativePathEnv(env.PATH ?? null, mounts)
  return pathEnv === null || pathEnv === undefined ? env : { ...env, PATH: pathEnv }
}

/**
 * Resolve an agent program as a WSL-host orcad must: never a Windows-drive copy. `null` means only a
 * Windows copy exists; a bare name would reach it through the spawn's own PATH lookup.
 */
export function resolveGuestNativeProgram(
  command: string,
  options: NonNullable<Parameters<typeof resolveCliCommand>[1]>,
  resolve: typeof resolveCliCommand = resolveCliCommand,
  mounts: readonly string[] = readGuestWindowsDriveMounts()
): string | null {
  if (mounts.length === 0) {
    return resolve(command, options)
  }
  const native = resolve(command, {
    ...options,
    pathEnv: guestNativePathEnv(options.pathEnv, mounts),
    pathDirectories: options.pathDirectories?.filter(
      (dir) => !isUnderWindowsDriveMount(dir, mounts)
    ),
    installDirAllowed: (dir) => !isUnderWindowsDriveMount(dir.replace(/\/+$/, ''), mounts)
  })
  if (isAbsolute(native) && !isUnderWindowsDriveMount(dirname(native), mounts)) {
    return native
  }
  return hasWindowsDriveCopy(command, options, resolve, mounts) ? null : native
}

/** Async counterpart of {@link resolveGuestNativeProgram}; null means only a Windows copy exists. */
export async function resolveGuestNativeProgramAsync(
  command: string,
  options: AsyncResolveCommandOptions,
  mounts?: readonly string[]
): Promise<string | null> {
  options.signal?.throwIfAborted()
  const resolvedMounts = mounts ?? (await readGuestWindowsDriveMountsAsync())
  options.signal?.throwIfAborted()
  if (resolvedMounts.length === 0) {
    return resolveCliCommandAsync(command, options)
  }
  const pathValue = options.pathEnv ?? process.env.PATH ?? null
  const filteredPath =
    pathValue === null ? undefined : withoutWindowsDriveMountDirs(pathValue, resolvedMounts)
  const hasOpaqueFilter = Boolean(options.installDirAllowed && !options.lookupScope)
  const mountsKey = JSON.stringify([...resolvedMounts].sort())
  const callerScope = options.lookupScope ?? null
  const callerInstallDirAllowed = options.installDirAllowed
  const native = await resolveCliCommandAsync(command, {
    ...options,
    ...(filteredPath === undefined ? {} : { pathEnv: filteredPath }),
    pathDirectories: options.pathDirectories?.filter(
      (dir) => !isUnderWindowsDriveMount(dir, resolvedMounts)
    ),
    installDirAllowed: (dir) =>
      !isUnderWindowsDriveMount(dir.replace(/\/+$/, ''), resolvedMounts) &&
      (callerInstallDirAllowed ? callerInstallDirAllowed(dir) : true),
    ...(hasOpaqueFilter
      ? {}
      : { lookupScope: JSON.stringify(['wsl-native', mountsKey, callerScope]) })
  })
  if (isAbsolute(native) && !isUnderWindowsDriveMount(dirname(native), resolvedMounts)) {
    return native
  }
  options.signal?.throwIfAborted()
  // Partition WSL opt-in lookups from generic resolveCliCommandAsync calls inside a refresh pass.
  const windows = await resolveCliCommandAsync(command, {
    ...options,
    ...(hasOpaqueFilter
      ? {}
      : { lookupScope: JSON.stringify(['wsl-windows-copy', mountsKey, callerScope]) })
  })
  return isAbsolute(windows) && isUnderWindowsDriveMount(dirname(windows), resolvedMounts)
    ? null
    : native
}

function hasWindowsDriveCopy(
  command: string,
  options: NonNullable<Parameters<typeof resolveCliCommand>[1]>,
  resolve: typeof resolveCliCommand,
  mounts: readonly string[]
): boolean {
  const key = [
    command,
    options.pathDirectories
      ? JSON.stringify(options.pathDirectories)
      : (options.pathEnv ?? process.env.PATH ?? ''),
    options.homePath ?? '',
    options.platform ?? '',
    mounts.join(':')
  ].join('\0')
  let verdicts = windowsCopyVerdicts.get(resolve)
  if (!verdicts) {
    verdicts = new Map()
    windowsCopyVerdicts.set(resolve, verdicts)
  }
  const now = Date.now()
  const known = verdicts.get(key)
  if (known && now - known.checkedAt < WINDOWS_COPY_VERDICT_TTL_MS) {
    return known.windowsOnly
  }
  const windowsOnly = isAbsolute(resolve(command, options))
  if (verdicts.size >= WINDOWS_COPY_VERDICT_LIMIT) {
    verdicts.clear()
  }
  verdicts.set(key, { windowsOnly, checkedAt: now })
  return windowsOnly
}
