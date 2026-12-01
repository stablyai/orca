// WSL-host orcad must ignore Windows CLI shims; identify mounts by type because the automount root is configurable.
import { existsSync, readFileSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { resolveCliCommand } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import { resolveCliCommandAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'

const WINDOWS_DRIVE_MOUNT_TYPES = new Set(['drvfs', '9p', 'virtiofs'])

import { ORCAD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

let cachedGuestMounts: readonly string[] | null = null
let pendingGuestMounts: Promise<readonly string[]> | null = null

// The Windows-copy check stats every drive-mounted PATH entry (~50 ms cold); reuse a recent verdict.
const WINDOWS_COPY_VERDICT_TTL_MS = 30_000
// Launch envs can vary PATH; bound what a long-lived host keeps.
const WINDOWS_COPY_VERDICT_LIMIT = 32
type WindowsCopyVerdict = { windowsOnly: boolean; checkedAt: number }
type VerdictMap = Map<string, WindowsCopyVerdict>
type ResolveCliAsync = typeof resolveCliCommandAsync
type ResolveCliOptions = NonNullable<Parameters<ResolveCliAsync>[1]>
// Default sync/async resolvers share verdicts so mixed callers do not repeat full-PATH scans.
const defaultWindowsCopyVerdicts: VerdictMap = new Map()
const windowsCopyVerdicts = new WeakMap<typeof resolveCliCommand, VerdictMap>()
const asyncWindowsCopyVerdicts = new WeakMap<ResolveCliAsync, VerdictMap>()
const asyncWindowsCopyInFlight = new WeakMap<ResolveCliAsync, Map<string, Promise<boolean>>>()

function getOrCreateMap<K extends object, V>(store: WeakMap<K, Map<string, V>>, key: K) {
  let map = store.get(key)
  if (!map) {
    map = new Map()
    store.set(key, map)
  }
  return map
}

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
  if (pendingGuestMounts) {
    return pendingGuestMounts
  }
  const load = (async () => {
    let mounts: string[] = []
    if (process.env[ORCAD_WSL_HOST_ENV] === '1' && (await isWslGuestProcessAsync())) {
      try {
        mounts = parseWindowsDriveMountPoints(await readFile('/proc/mounts', 'utf8'))
      } catch {
        // Unreadable: keep PATH as is rather than guess which entries are Windows drives.
      }
    }
    cachedGuestMounts = mounts
    return mounts
  })().finally(() => {
    if (pendingGuestMounts === load) {
      pendingGuestMounts = null
    }
  })
  pendingGuestMounts = load
  return load
}

export function stripWindowsDriveMountPath(
  pathEnv: string | null | undefined,
  mounts: readonly string[]
): string | null | undefined {
  if (mounts.length === 0) {
    return pathEnv
  }
  const value = pathEnv ?? process.env.PATH ?? null
  return value === null ? null : withoutWindowsDriveMountDirs(value, mounts)
}

/** Keep CLI launches consistent with detection by removing Windows drive PATH entries only in WSL-host orcad. */
export function guestNativePathEnv(
  pathEnv: string | null | undefined,
  mounts: readonly string[] = readGuestWindowsDriveMounts()
): string | null | undefined {
  return stripWindowsDriveMountPath(pathEnv, mounts)
}

/** A one-shot agent child's env on a WSL-host orcad: its PATH lookup can't reach a Windows shim. */
export function guestNativeSpawnEnv(
  env: NodeJS.ProcessEnv,
  mounts: readonly string[] = readGuestWindowsDriveMounts()
): NodeJS.ProcessEnv {
  if (mounts.length === 0) {
    return env
  }
  const pathEnv = stripWindowsDriveMountPath(env.PATH ?? null, mounts)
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
    pathEnv: stripWindowsDriveMountPath(options.pathEnv, mounts),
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
  options: ResolveCliOptions,
  mounts?: readonly string[],
  resolve: ResolveCliAsync = resolveCliCommandAsync
): Promise<string | null> {
  const effectiveMounts = mounts ?? (await readGuestWindowsDriveMountsAsync())
  if (effectiveMounts.length === 0) {
    return resolve(command, options)
  }
  const native = await resolve(command, {
    ...options,
    pathEnv: stripWindowsDriveMountPath(options.pathEnv, effectiveMounts),
    installDirAllowed: (dir) => !isUnderWindowsDriveMount(dir.replace(/\/+$/, ''), effectiveMounts)
  })
  if (isAbsolute(native) && !isUnderWindowsDriveMount(dirname(native), effectiveMounts)) {
    return native
  }
  return (await hasWindowsDriveCopyAsync(command, options, resolve, effectiveMounts))
    ? null
    : native
}

function windowsCopyVerdictKey(
  command: string,
  options: ResolveCliOptions,
  mounts: readonly string[]
): string {
  return [
    command,
    options.pathEnv ?? process.env.PATH ?? '',
    options.homePath ?? '',
    options.platform ?? '',
    mounts.join(':')
  ].join('\0')
}

function recordWindowsCopyVerdict(
  verdicts: VerdictMap,
  key: string,
  resolved: string,
  mounts: readonly string[],
  checkedAt: number
): boolean {
  const windowsOnly = isAbsolute(resolved) && isUnderWindowsDriveMount(dirname(resolved), mounts)
  if (verdicts.size >= WINDOWS_COPY_VERDICT_LIMIT) {
    verdicts.clear()
  }
  verdicts.set(key, { windowsOnly, checkedAt })
  return windowsOnly
}

async function hasWindowsDriveCopyAsync(
  command: string,
  options: ResolveCliOptions,
  resolve: ResolveCliAsync,
  mounts: readonly string[]
): Promise<boolean> {
  const key = windowsCopyVerdictKey(command, options, mounts)
  const verdicts =
    resolve === resolveCliCommandAsync
      ? defaultWindowsCopyVerdicts
      : getOrCreateMap(asyncWindowsCopyVerdicts, resolve)
  const known = verdicts.get(key)
  if (known && Date.now() - known.checkedAt < WINDOWS_COPY_VERDICT_TTL_MS) {
    return known.windowsOnly
  }
  const inFlight = getOrCreateMap(asyncWindowsCopyInFlight, resolve)
  const existing = inFlight.get(key)
  if (existing) {
    return existing
  }
  const pending = resolve(command, options)
    .then((resolved) => recordWindowsCopyVerdict(verdicts, key, resolved, mounts, Date.now()))
    .finally(() => {
      if (inFlight.get(key) === pending) {
        inFlight.delete(key)
      }
    })
  inFlight.set(key, pending)
  return pending
}

function hasWindowsDriveCopy(
  command: string,
  options: NonNullable<Parameters<typeof resolveCliCommand>[1]>,
  resolve: typeof resolveCliCommand,
  mounts: readonly string[]
): boolean {
  const key = windowsCopyVerdictKey(command, options, mounts)
  const verdicts =
    resolve === resolveCliCommand
      ? defaultWindowsCopyVerdicts
      : getOrCreateMap(windowsCopyVerdicts, resolve)
  const now = Date.now()
  const known = verdicts.get(key)
  if (known && now - known.checkedAt < WINDOWS_COPY_VERDICT_TTL_MS) {
    return known.windowsOnly
  }
  return recordWindowsCopyVerdict(verdicts, key, resolve(command, options), mounts, now)
}
