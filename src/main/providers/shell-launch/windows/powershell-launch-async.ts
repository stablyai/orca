import { readdir, readlink, stat } from 'node:fs/promises'
import { win32 as pathWin32 } from 'node:path'
import type { WindowsPowerShellImplementation } from './powershell'
import {
  getPwshInstallRoots,
  getPwshSearchEnvs,
  getWindowsPowerShellPath,
  isLaunchablePwshTarget,
  isPreviewPwshPath,
  isWindowsAppExecutionAliasPath,
  listPwshInstallRoots,
  orderPwshCandidates,
  powerShellFamilyOf,
  prefersPwsh,
  readAppPathValues,
  type WindowsPowerShellResolveOptions
} from './pwsh-install-candidates'

async function isRealExecutableAsync(candidate: string): Promise<boolean> {
  // Zero-byte alias stubs are never launchable even if a future Windows moves them.
  if (isWindowsAppExecutionAliasPath(candidate)) {
    return false
  }
  try {
    const info = await stat(candidate)
    return info.isFile() && info.size > 0
  } catch {
    return false
  }
}

async function resolveAppExecutionAliasAsync(candidate: string): Promise<string | null> {
  try {
    return pathWin32.resolve(pathWin32.dirname(candidate), await readlink(candidate))
  } catch {
    return null
  }
}

const PWSH_DISCOVERY_CACHE_TTL_MS = 30_000
let cachedWindowsPwsh: { path: string | null; checkedAt: number } | null = null
let windowsPwshProbeInFlight: Promise<string | null> | null = null
let windowsPwshFreshProbeInFlight: Promise<string | null> | null = null
let windowsPwshCacheGeneration = 0

function isDefaultPwshOptions(options: WindowsPowerShellResolveOptions): boolean {
  return (
    options.env === undefined &&
    options.isRealExecutable === undefined &&
    options.resolveAppExecutionAlias === undefined &&
    options.listDirectory === undefined &&
    options.readAppPaths === undefined &&
    (options.platform === undefined || options.platform === process.platform)
  )
}

function isPwshCacheFresh(checkedAt: number): boolean {
  const age = Date.now() - checkedAt
  return age >= 0 && age < PWSH_DISCOVERY_CACHE_TTL_MS
}

async function scanWindowsPwshAsync(
  options: WindowsPowerShellResolveOptions
): Promise<string | null> {
  if ((options.platform ?? process.platform) !== 'win32') {
    return null
  }
  const isRealExecutable = options.isRealExecutable ?? isRealExecutableAsync
  const resolveAlias = options.resolveAppExecutionAlias ?? resolveAppExecutionAliasAsync
  const envs = getPwshSearchEnvs(options)
  const roots = getPwshInstallRoots(envs)
  const listings = new Map<string, readonly string[]>()
  await Promise.all(
    listPwshInstallRoots(roots).map(async (dir) => {
      const names = options.listDirectory
        ? options.listDirectory(dir)
        : await readdir(dir).catch(() => [])
      listings.set(dir, names)
    })
  )
  const candidates = orderPwshCandidates({
    envs,
    roots,
    listDirectory: (dir) => listings.get(dir) ?? [],
    appPaths: (options.readAppPaths ?? readAppPathValues)()
  })
  let firstPreview: string | null = null
  for (const candidate of candidates) {
    const target = isWindowsAppExecutionAliasPath(candidate)
      ? await resolveAlias(candidate)
      : candidate
    if (isLaunchablePwshTarget(candidate, target) && (await isRealExecutable(target))) {
      const found = pathWin32.normalize(target)
      // A flat Store alias can resolve to a preview package; previews wait for every stable candidate.
      if (!isPreviewPwshPath(found)) {
        return found
      }
      firstPreview ??= found
    }
  }
  return firstPreview
}

async function probeDefaultWindowsPwshAsync(generation: number): Promise<string | null> {
  const path = await scanWindowsPwshAsync({})
  if (generation === windowsPwshCacheGeneration) {
    cachedWindowsPwsh = { path, checkedAt: Date.now() }
  }
  return path
}

/** Same search as the sync resolver; default calls share a 30s single-flight cache. */
export async function findWindowsPwshAsync(
  options: WindowsPowerShellResolveOptions = {}
): Promise<string | null> {
  if (!isDefaultPwshOptions(options)) {
    return scanWindowsPwshAsync(options)
  }
  if (process.platform !== 'win32') {
    return null
  }
  if (cachedWindowsPwsh && isPwshCacheFresh(cachedWindowsPwsh.checkedAt)) {
    return cachedWindowsPwsh.path
  }
  if (windowsPwshFreshProbeInFlight) {
    return windowsPwshFreshProbeInFlight
  }
  if (!windowsPwshProbeInFlight) {
    const generation = windowsPwshCacheGeneration
    const inFlight = probeDefaultWindowsPwshAsync(generation).finally(() => {
      if (windowsPwshProbeInFlight === inFlight) {
        windowsPwshProbeInFlight = null
      }
    })
    windowsPwshProbeInFlight = inFlight
  }
  return windowsPwshProbeInFlight
}

/** resolveWindowsPowerShellLaunch without blocking the event loop. */
export async function resolveWindowsPowerShellLaunchAsync(
  shell: string | undefined,
  implementation: WindowsPowerShellImplementation | undefined,
  options: WindowsPowerShellResolveOptions = {}
): Promise<string | null> {
  const family = powerShellFamilyOf(shell)
  if ((options.platform ?? process.platform) !== 'win32' || !family || !shell) {
    return null
  }
  const isRealExecutable = options.isRealExecutable ?? isRealExecutableAsync
  const trimmed = shell.trim()
  const given =
    pathWin32.isAbsolute(trimmed) && (await isRealExecutable(trimmed))
      ? pathWin32.normalize(trimmed)
      : null
  if (family === 'pwsh.exe' && given) {
    return given
  }
  const pwsh = prefersPwsh(family, implementation) ? await findWindowsPwshAsync(options) : null
  const inbox = getWindowsPowerShellPath(options.env ?? process.env)
  return pwsh ?? given ?? ((await isRealExecutable(inbox)) ? inbox : null)
}

/** Fresh async availability check for explicit IPC/RPC capability reads; joins concurrent requests. */
export async function isWindowsPwshInstalledAsync(
  options: WindowsPowerShellResolveOptions = {}
): Promise<boolean> {
  if (!isDefaultPwshOptions(options)) {
    return (await scanWindowsPwshAsync(options)) !== null
  }
  if (process.platform !== 'win32') {
    return false
  }
  if (!windowsPwshFreshProbeInFlight) {
    windowsPwshCacheGeneration += 1
    windowsPwshProbeInFlight = null
    const generation = windowsPwshCacheGeneration
    const inFlight = probeDefaultWindowsPwshAsync(generation).finally(() => {
      if (windowsPwshFreshProbeInFlight === inFlight) {
        windowsPwshFreshProbeInFlight = null
      }
    })
    windowsPwshFreshProbeInFlight = inFlight
  }
  return (await windowsPwshFreshProbeInFlight) !== null
}
