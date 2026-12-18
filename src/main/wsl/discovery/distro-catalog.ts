import { runProcessSync } from '@orca/process-host'
import { filterUserWslDistros, parseWslDistros } from './wsl-distro-list-output'
import { wslDistroListRetryDelayMs } from './wsl-distro-retry'
import { dropStaleWslAvailabilityFailure } from './wsl-availability'
import {
  WSL_PROBE_TIMEOUT_MS,
  runWslExe,
  wslExeProcessSpec,
  wslExeStdout
} from '../execution/wsl-exe-process'
import {
  isWslListOutputLost,
  listedOrRegisteredWslDistros,
  readRegisteredWslDistrosLater,
  runningWhenListedNone
} from './wsl-registered-distro-fallback'
import {
  resolveRunningWslDistros,
  type RunningWslDistroReadOptions
} from './wsl-running-distro-cache'
import { getWslHomeAsync, wslHomeProbeArgs, wslHomeProbeCache } from './wsl-home-probe'
import { getCachedWslHome, rememberWslHome } from './wsl-home-cache'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { notifyWslDiscoveryChanged } from './wsl-discovery-change'
import {
  isWslDistroForgotten,
  noteWslDistroForgotten,
  settleForgottenWslDistros,
  takeForgottenWslDistroRecheck
} from './wsl-forgotten-distros'
// Home probes moved out to keep this module to the distro list; callers still import them here.
export { getWslHomeAsync } from './wsl-home-probe'
import {
  peekWslInstallation,
  peekWslInstallationAndRefreshIfDue,
  readWslInstallation
} from './wsl-installation'

let wslDistroCache: string[] | null = null
let wslDefaultDistro: string | null = null
let listedLaunchDefault: string | null = null
let wslDefaultSequence = 0
let wslDistroListInFlight: Promise<string[]> | null = null

// Empty and failed probes stay retryable, with capped backoff to avoid repeatedly spawning wsl.exe.
let wslDistroListRetryAfterMs = 0
let wslDistroListEmptyStreak = 0
let wslDistroProbeSequence = 0
let wslDistroCacheSequence = 0

// Why: a missing WSL install never becomes a distro list. Caching the absence stops the 5-minute wsl.exe retry.
let wslInstallationAbsent = false

function rememberWslInstallationAbsent(): string[] {
  wslInstallationAbsent = true
  wslDistroCache = []
  wslDefaultDistro = null
  wslDistroListRetryAfterMs = 0
  return wslDistroCache
}

function armWslDistroListRetry(): void {
  const now = Date.now()
  // Concurrent completions belong to the retry window already armed by the first result.
  if (now < wslDistroListRetryAfterMs) {
    return
  }
  wslDistroListEmptyStreak += 1
  wslDistroListRetryAfterMs = now + wslDistroListRetryDelayMs(wslDistroListEmptyStreak)
}

// Provisioning can return zero distros; retry empty answers while retaining them for missing-distro repair prompts.
function cacheWslDistroList(
  rawDistros: string[],
  probeSequence: number,
  launchDefault: string | null
): string[] {
  const userDistros = filterUserWslDistros(rawDistros)
  // An older positive result must not replace the newer lifetime-stable list.
  if (
    probeSequence < wslDistroCacheSequence &&
    (userDistros.length === 0 || wslDistroCache?.length || userDistros.some(isWslDistroForgotten))
  ) {
    return wslDistroCache ?? []
  }
  // A late empty result must not erase a list found by another overlapping probe.
  if (userDistros.length === 0 && wslDistroCache !== null && wslDistroCache.length > 0) {
    return wslDistroCache
  }
  wslDistroCacheSequence = probeSequence
  listedLaunchDefault = launchDefault
  settleForgottenWslDistros(userDistros)
  const previous = wslDefaultDistro
  const defaultConfirmed =
    probeSequence > wslDefaultSequence && userDistros.length > 0 && !!launchDefault
  if (probeSequence > wslDefaultSequence && userDistros.length) {
    wslDefaultSequence = probeSequence
    wslDefaultDistro = userDistros[0]
  }
  const changed =
    previous !== wslDefaultDistro || wslDistroCache?.join('\0') !== userDistros.join('\0')
  wslDistroCache = userDistros
  // After the list is written, so route reconciliation never sees half-updated discovery.
  if (userDistros.length > 0) {
    dropStaleWslAvailabilityFailure()
  }
  notifyWslDiscoveryChanged({ changed, defaultConfirmed })
  if (wslDistroCache.length === 0) {
    armWslDistroListRetry()
  }
  return wslDistroCache
}

function shouldReuseCachedWslDistros(): boolean {
  return !!wslDistroCache && (wslDistroCache.length > 0 || Date.now() < wslDistroListRetryAfterMs)
}

export function listWslDistros(): string[] {
  if (wslInstallationAbsent || shouldReuseCachedWslDistros()) {
    return wslDistroCache ?? []
  }

  if (process.platform !== 'win32') {
    wslDistroCache = []
    return wslDistroCache
  }
  if (Date.now() < wslDistroListRetryAfterMs) {
    return wslDistroCache ?? []
  }

  const installed = peekWslInstallationAndRefreshIfDue()
  if (installed === 'absent') {
    return rememberWslInstallationAbsent()
  }
  // No registered service key and no sc.exe verdict yet: a sync wsl.exe could open the installer.
  if (installed === null) {
    void listWslDistrosAsync()
    return wslDistroCache ?? []
  }

  try {
    const probeSequence = ++wslDistroProbeSequence
    const output = wslExeStdout(
      runProcessSync({
        ...wslExeProcessSpec(['--list', '--quiet'], WSL_PROBE_TIMEOUT_MS),
        captureStdoutAsBytes: true
      })
    )
    const listed = parseWslDistros(output)
    if (listed.length === 0) {
      readRegisteredWslDistrosLater((found, raw) => cacheWslDistroList(found, probeSequence, raw))
    }
    return cacheWslDistroList(listed, probeSequence, listed[0] ?? null)
  } catch {
    armWslDistroListRetry()
    return wslDistroCache ?? []
  }
}

export function listWslDistrosAsync(): Promise<string[]> {
  return readWslDistroList(false)
}

export async function readListedWslDefault(refresh: boolean) {
  const before = wslDistroProbeSequence
  const revision = wslDistroCacheSequence
  await readWslDistroList(refresh)
  return {
    launchDefault: wslDistroCacheSequence > revision ? listedLaunchDefault : null,
    revision: wslDistroCacheSequence,
    // A cached list, a joined probe or a removal cannot confirm a new default.
    fresh: wslDefaultSequence > before && wslDefaultSequence === wslDistroCacheSequence
  }
}

async function readWslDistroList(refresh: boolean): Promise<string[]> {
  if (wslInstallationAbsent) {
    return wslDistroCache ?? []
  }

  const recheck = takeForgottenWslDistroRecheck() || refresh
  if (wslDistroCache !== null && wslDistroCache.length > 0 && !recheck) {
    return wslDistroCache
  }
  // Join before checking negative cache: a sync empty result can arm backoff while a newer probe is pending.
  if (wslDistroListInFlight) {
    return wslDistroListInFlight
  }

  if (shouldReuseCachedWslDistros() && !recheck) {
    return wslDistroCache ?? []
  }

  if (process.platform !== 'win32') {
    wslDistroCache = []
    return wslDistroCache
  }
  if (Date.now() < wslDistroListRetryAfterMs) {
    return wslDistroCache ?? []
  }

  // Catch before sharing the promise so all concurrent callers receive the same fallback.
  const probeSequence = ++wslDistroProbeSequence
  const probe = readWslInstallation()
    .then((installed) => {
      if (installed === 'absent') {
        return rememberWslInstallationAbsent()
      }
      return runWslExe(['--list', '--quiet']).then(async (output) => {
        const { distros, launchDefault } = await listedOrRegisteredWslDistros(
          parseWslDistros(output)
        )
        return cacheWslDistroList(distros, probeSequence, launchDefault)
      })
    })
    .catch(() => {
      armWslDistroListRetry()
      return wslDistroCache ?? []
    })
    .finally(() => {
      // Only the probe that owns the slot may clear it; a test reset can install a newer one.
      if (wslDistroListInFlight === probe) {
        wslDistroListInFlight = null
      }
    })
  wslDistroListInFlight = probe
  return probe
}

export async function listRunningWslDistrosAsync(
  options: RunningWslDistroReadOptions = {}
): Promise<string[]> {
  if (process.platform !== 'win32') {
    return []
  }
  // The running-list failure backoff also caps at 5 minutes and would keep launching the installer.
  // A known install starts the wsl.exe probe before the first await so concurrent callers share it.
  // Confirmed absence is a confirmed empty list, even under requireConfirmed.
  if (peekWslInstallation() !== 'present' && (await readWslInstallation()) === 'absent') {
    return []
  }
  return resolveRunningWslDistros(
    () =>
      // A host known to lose redirected list output goes straight to the console.
      isWslListOutputLost()
        ? runningFromList('')
        : runWslExe(['--list', '--running', '--quiet'], {
            ...process.env,
            WSL_UTF8: '1'
          }).then(runningFromList),
    options
  )
}

// Empty means "none running" unless this host loses list output; then only a console can tell.
async function runningFromList(output: string): Promise<string[]> {
  const listed = parseWslDistros(output)
  if (listed.length > 0) {
    return filterUserWslDistros(listed)
  }
  return runningWhenListedNone(await listWslDistrosAsync(), WSL_PROBE_TIMEOUT_MS)
}

/** The registry confirmed `distro` unregistered: drop it from the lifetime list until it is listed again. */
export function forgetUnregisteredWslDistro(distro: string): void {
  const key = distro.trim().toLowerCase()
  if (!key || isWslDistroForgotten(distro)) {
    return
  }
  noteWslDistroForgotten(distro)
  listedLaunchDefault = null
  wslDistroCache = wslDistroCache?.filter((name) => name.trim().toLowerCase() !== key) ?? null
  if (wslDefaultDistro?.toLowerCase() === key) {
    wslDefaultDistro = wslDistroCache?.[0] ?? null
  }
  // Newer than any probe in flight, so a late answer that still lists it can't restore it.
  wslDistroCacheSequence = ++wslDistroProbeSequence
  if (wslDistroCache?.length === 0) {
    armWslDistroListRetry()
  }
  notifyWslDiscoveryChanged()
}

export function hasCachedWslDistros(): boolean {
  return wslDistroCache !== null
}

// Preserve stale answers for repair prompts; normal discovery refreshes them after backoff.
export function getCachedWslDistros(): string[] | null {
  return wslDistroCache
}

export function getDefaultWslDistro(options?: { cachedOnly?: boolean }): string | null {
  if (!options?.cachedOnly && !wslDefaultDistro) {
    listWslDistros()
  }
  return wslDefaultDistro
}

export function getWslDistroCatalogRevision(): number {
  return wslDistroCacheSequence
}

/** A registry read can see --set-default without a new installed-distro list. */
export function rememberWslDefaultDistro(distro: string | null): void {
  wslDefaultSequence = ++wslDistroProbeSequence
  const changed = wslDefaultDistro !== distro
  wslDefaultDistro = distro
  notifyWslDiscoveryChanged({ changed, defaultConfirmed: true })
}

/** Cache successful distro-home probes as Windows UNC paths. */
export function getWslHome(distro: string): string | null {
  const cachedHome = getCachedWslHome(distro)
  if (cachedHome !== undefined) {
    return cachedHome
  }
  // A second, 5 s-bounded probe would kill a boot the in-flight one is waiting out.
  if (wslHomeProbeCache.has(distro)) {
    return null
  }
  // A saved distro on a host without WSL must not reach wsl.exe, before the verdict or after it.
  const installed = process.platform === 'win32' ? peekWslInstallationAndRefreshIfDue() : 'present'
  if (installed === 'absent' || installed === null) {
    return null
  }

  try {
    const home = wslExeStdout(
      runProcessSync(wslExeProcessSpec(wslHomeProbeArgs(distro), WSL_PROBE_TIMEOUT_MS))
    ).trim()

    if (!home || !home.startsWith('/')) {
      return null
    }

    const uncPath = toWindowsWslPath(home, distro)
    return rememberWslHome(distro, uncPath)
  } catch {
    return null
  }
}

/** UNC home roots for distros that are running at discovery time. */
export async function listRunningWslHomeDirsAsync(): Promise<string[]> {
  const homes = await Promise.all(
    (await listRunningWslDistrosAsync()).map((distro) => getWslHomeAsync(distro))
  )
  return homes.filter((home): home is string => Boolean(home))
}
