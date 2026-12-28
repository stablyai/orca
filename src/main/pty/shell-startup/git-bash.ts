import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import {
  isWindowsGitBashShell,
  resolveAvailableWindowsTerminalShell
} from '../../../shared/shell/launch/windows-terminal-shell'
import { clearGitForWindowsLauncherMemo } from './git-bash-launcher'
import {
  classifyWindowsGitBashShellRequest,
  getGitBashCandidatePaths,
  isGitForWindowsBashPath
} from './git-bash-paths'

export { isGitForWindowsBashLauncherPathAsync } from './git-bash-launcher'
export {
  getGitBashCandidatePaths,
  isGitForWindowsBashPath,
  isPotentialWindowsGitBashShell,
  isWindowsGitBashShellPath
} from './git-bash-paths'

type GitBashPathOptions = {
  env?: NodeJS.ProcessEnv
  exists?: (path: string) => boolean
  platform?: NodeJS.Platform
}

export type AsyncGitBashPathOptions = {
  env?: NodeJS.ProcessEnv
  pathExists?: (path: string) => Promise<boolean>
  platform?: NodeJS.Platform
}

const GIT_BASH_AVAILABILITY_CACHE_TTL_MS = 30_000
let cachedGitBash: { path: string | null; checkedAt: number } | null = null
let gitBashProbeInFlight: Promise<string | null> | null = null
let gitBashFreshProbeInFlight: Promise<string | null> | null = null
let gitBashCacheGeneration = 0

function isDefaultAsyncProbeOptions(options: AsyncGitBashPathOptions): boolean {
  return (
    options.env === undefined &&
    options.pathExists === undefined &&
    (options.platform === undefined || options.platform === process.platform)
  )
}

function isCacheFresh(checkedAt: number): boolean {
  const age = Date.now() - checkedAt
  return age >= 0 && age < GIT_BASH_AVAILABILITY_CACHE_TTL_MS
}

function cachedAvailable(): boolean | undefined {
  return cachedGitBash === null ? undefined : cachedGitBash.path !== null
}

function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

export function resolveGitBashPath(options: GitBashPathOptions = {}): string | null {
  if ((options.platform ?? process.platform) !== 'win32') {
    return null
  }
  const exists = options.exists ?? existsSync
  for (const candidate of getGitBashCandidatePaths(options.env ?? process.env)) {
    if (isGitForWindowsBashPath(candidate) && exists(candidate)) {
      return candidate
    }
  }
  return null
}

export function isGitBashAvailable(): boolean {
  const path = resolveGitBashPath()
  seedDefaultGitBashAvailability(path)
  return path !== null
}

export function seedDefaultGitBashAvailability(path: string | null): void {
  gitBashCacheGeneration += 1
  cachedGitBash = { path, checkedAt: Date.now() }
  gitBashProbeInFlight = null
  gitBashFreshProbeInFlight = null
}

async function scanGitBashPathAsync(options: AsyncGitBashPathOptions = {}): Promise<string | null> {
  if ((options.platform ?? process.platform) !== 'win32') {
    return null
  }
  const checkPathExists = options.pathExists ?? pathExists
  for (const candidate of getGitBashCandidatePaths(options.env ?? process.env)) {
    if (isGitForWindowsBashPath(candidate) && (await checkPathExists(candidate))) {
      return candidate
    }
  }
  return null
}

async function probeDefaultGitBashPathAsync(generation: number): Promise<string | null> {
  const path = await scanGitBashPathAsync()
  if (generation === gitBashCacheGeneration) {
    cachedGitBash = { path, checkedAt: Date.now() }
  }
  return path
}

function warmGitBashPathCache(): Promise<string | null> {
  if (process.platform !== 'win32') {
    return Promise.resolve(null)
  }
  if (cachedGitBash && isCacheFresh(cachedGitBash.checkedAt)) {
    return Promise.resolve(cachedGitBash.path)
  }
  if (gitBashFreshProbeInFlight) {
    return gitBashFreshProbeInFlight
  }
  if (!gitBashProbeInFlight) {
    const generation = gitBashCacheGeneration
    const inFlight = probeDefaultGitBashPathAsync(generation).finally(() => {
      if (gitBashProbeInFlight === inFlight) {
        gitBashProbeInFlight = null
      }
    })
    gitBashProbeInFlight = inFlight
  }
  return gitBashProbeInFlight
}

/** Warm or refresh the async Git Bash probe without blocking the event loop. */
export function warmGitBashAvailabilityCache(): Promise<boolean> {
  return warmGitBashPathCache().then((path) => path !== null)
}

/** Search the disk now and update the cache; joins concurrent requests. */
export function refreshGitBashPathAsync(): Promise<string | null> {
  if (process.platform !== 'win32') {
    return Promise.resolve(null)
  }
  if (!gitBashFreshProbeInFlight) {
    gitBashCacheGeneration += 1
    gitBashProbeInFlight = null
    const generation = gitBashCacheGeneration
    const inFlight = probeDefaultGitBashPathAsync(generation).finally(() => {
      if (gitBashFreshProbeInFlight === inFlight) {
        gitBashFreshProbeInFlight = null
      }
    })
    gitBashFreshProbeInFlight = inFlight
  }
  return gitBashFreshProbeInFlight
}

/** Fresh async availability check for explicit IPC/RPC capability reads; joins concurrent requests. */
export async function refreshGitBashAvailabilityAsync(
  options: AsyncGitBashPathOptions = {}
): Promise<boolean> {
  const path = isDefaultAsyncProbeOptions(options)
    ? await refreshGitBashPathAsync()
    : await scanGitBashPathAsync(options)
  return path !== null
}

export type SetupGitBashProbe = { shell: string; path: string | null }

/** Call before a host picks a shell and quotes for it, so quoting, setup and spawn share one fresh answer. */
export async function refreshGitBashForConfiguredShell(
  shell: string | undefined
): Promise<SetupGitBashProbe | undefined> {
  if (process.platform === 'win32' && shell && isDefaultGitBashShellRequest(shell)) {
    return { shell: shell.trim(), path: await refreshGitBashPathAsync() }
  }
  return undefined
}

function isDefaultGitBashShellRequest(shell: string | undefined): boolean {
  return shell !== undefined && classifyWindowsGitBashShellRequest(shell).kind === 'default'
}

/** Warm the Git Bash cache up to `timeoutMs`; a slow probe continues in the background. */
export function warmGitBashAvailabilityWithin(timeoutMs: number): Promise<boolean | undefined> {
  if (process.platform !== 'win32') {
    return Promise.resolve(false)
  }
  const probe = warmGitBashAvailabilityCache()
  if (timeoutMs <= 0) {
    return Promise.resolve(cachedAvailable())
  }
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        resolve(cachedAvailable())
      }
    }, timeoutMs)
    timer.unref?.()
    void probe.then((available) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve(available)
      }
    })
  })
}

/** Read the last async-probed Git Bash availability without blocking; refreshes in background when stale. */
export function readCachedGitBashAvailability(): boolean | undefined {
  if (process.platform !== 'win32') {
    return false
  }
  if (!cachedGitBash || !isCacheFresh(cachedGitBash.checkedAt)) {
    void warmGitBashAvailabilityCache()
  }
  return cachedAvailable()
}

export function setGitBashAvailabilityCacheForTests(
  available: boolean | null,
  path: string | null = 'C:\\Program Files\\Git\\bin\\bash.exe'
): void {
  gitBashCacheGeneration += 1
  cachedGitBash =
    available === null ? null : { path: available ? path : null, checkedAt: Date.now() }
  gitBashProbeInFlight = null
  gitBashFreshProbeInFlight = null
  clearGitForWindowsLauncherMemo()
}

/** resolveGitBashPath without blocking the event loop. A cached path is searched for again, since it may
 *  have been removed; a cached miss is kept, so the spawn matches a command already quoted for PowerShell. */
export async function resolveGitBashPathAsync(
  options: AsyncGitBashPathOptions = {}
): Promise<string | null> {
  if (!isDefaultAsyncProbeOptions(options)) {
    return scanGitBashPathAsync(options)
  }
  if (cachedGitBash?.path === null && isCacheFresh(cachedGitBash.checkedAt)) {
    return null
  }
  return refreshGitBashPathAsync()
}

/** isGitBashAvailable without blocking the event loop; caches like resolveGitBashPathAsync. */
export async function isGitBashAvailableAsync(
  options: AsyncGitBashPathOptions = {}
): Promise<boolean> {
  return (await resolveGitBashPathAsync(options)) !== null
}

/** Resolve a saved `git-bash` preference from the non-blocking availability cache. */
export function resolveCachedWindowsTerminalShell(
  shell: string | undefined,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (platform !== 'win32' || !isWindowsGitBashShell(shell)) {
    return shell
  }
  return resolveAvailableWindowsTerminalShell(shell, readCachedGitBashAvailability()) ?? shell
}

/** Async Git Bash resolution for spawn and launch preparation paths. */
export async function resolveEffectiveWindowsTerminalShellAsync(
  shell: string | undefined,
  options: AsyncGitBashPathOptions = {}
): Promise<string | undefined> {
  if ((options.platform ?? process.platform) !== 'win32' || !isWindowsGitBashShell(shell)) {
    return shell
  }
  return (
    resolveAvailableWindowsTerminalShell(shell, await isGitBashAvailableAsync(options)) ?? shell
  )
}

export function resolveWindowsGitBashShellPath(
  shell: string,
  options: GitBashPathOptions = {}
): string | null {
  const request = classifyWindowsGitBashShellRequest(shell)
  if (request.kind === 'none') {
    return null
  }
  if (request.kind === 'default') {
    return resolveGitBashPath(options)
  }
  // Reject stale configured paths before setup commits to a shell the PTY cannot spawn.
  const exists = options.exists ?? existsSync
  return exists(request.candidate) ? request.candidate : null
}

export async function resolveWindowsGitBashShellPathAsync(
  shell: string,
  options: AsyncGitBashPathOptions = {}
): Promise<string | null> {
  const request = classifyWindowsGitBashShellRequest(shell)
  if (request.kind === 'none') {
    return null
  }
  if (request.kind === 'default') {
    return resolveGitBashPathAsync(options)
  }
  const checkPathExists = options.pathExists ?? pathExists
  return (await checkPathExists(request.candidate)) ? request.candidate : null
}
