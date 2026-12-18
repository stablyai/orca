import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { win32 as pathWin32 } from 'node:path'
import {
  isWindowsGitBashShell,
  resolveAvailableWindowsTerminalShell
} from '../../../shared/shell/launch/windows-terminal-shell'
import {
  GIT_FOR_WINDOWS_BASH_LAUNCHER_PATTERN,
  getGitBashCandidatePaths,
  isGitForWindowsBashPath
} from './git-bash-paths'

export {
  getGitBashCandidatePaths,
  isGitForWindowsBashPath,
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
let cachedGitBashAvailability: { available: boolean; checkedAt: number } | null = null
let gitBashProbeInFlight: Promise<boolean> | null = null
let gitBashCacheGeneration = 0

export function resolveGitBashPath(options: GitBashPathOptions = {}): string | null {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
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

function isDefaultAsyncProbeOptions(options: AsyncGitBashPathOptions): boolean {
  return (
    options.env === undefined && options.pathExists === undefined && options.platform === undefined
  )
}

export function isGitBashAvailable(): boolean {
  const available = resolveGitBashPath() !== null
  seedDefaultGitBashAvailability(available)
  return available
}

export function seedDefaultGitBashAvailability(available: boolean): void {
  gitBashCacheGeneration += 1
  cachedGitBashAvailability = { available, checkedAt: Date.now() }
}

async function probeGitBashAvailabilityAsync(
  options: AsyncGitBashPathOptions = {},
  generation = gitBashCacheGeneration
): Promise<boolean> {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
    return false
  }
  const available = (await resolveGitBashPathAsync(options)) !== null
  if (isDefaultAsyncProbeOptions(options) && generation === gitBashCacheGeneration) {
    cachedGitBashAvailability = { available, checkedAt: Date.now() }
  }
  return available
}

/** Warm or refresh the async Git Bash probe without blocking the event loop. */
export function warmGitBashAvailabilityCache(): Promise<boolean> {
  if (process.platform !== 'win32') {
    return Promise.resolve(false)
  }
  if (
    cachedGitBashAvailability &&
    Date.now() - cachedGitBashAvailability.checkedAt < GIT_BASH_AVAILABILITY_CACHE_TTL_MS
  ) {
    return Promise.resolve(cachedGitBashAvailability.available)
  }
  if (!gitBashProbeInFlight) {
    const generation = gitBashCacheGeneration
    const inFlight = probeGitBashAvailabilityAsync({}, generation).finally(() => {
      if (gitBashProbeInFlight === inFlight) {
        gitBashProbeInFlight = null
      }
    })
    gitBashProbeInFlight = inFlight
  }
  return gitBashProbeInFlight
}

/** Warm the Git Bash cache up to `timeoutMs`; a slow probe continues in the background. */
export function warmGitBashAvailabilityWithin(timeoutMs: number): Promise<boolean | undefined> {
  if (process.platform !== 'win32') {
    return Promise.resolve(false)
  }
  const probe = warmGitBashAvailabilityCache()
  if (timeoutMs <= 0) {
    return Promise.resolve(cachedGitBashAvailability?.available)
  }
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        resolve(cachedGitBashAvailability?.available)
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
  if (
    !cachedGitBashAvailability ||
    Date.now() - cachedGitBashAvailability.checkedAt >= GIT_BASH_AVAILABILITY_CACHE_TTL_MS
  ) {
    void warmGitBashAvailabilityCache()
  }
  return cachedGitBashAvailability?.available
}

export function setGitBashAvailabilityCacheForTests(available: boolean | null): void {
  gitBashCacheGeneration += 1
  cachedGitBashAvailability = available === null ? null : { available, checkedAt: Date.now() }
  gitBashProbeInFlight = null
}

/** resolveGitBashPath without blocking the event loop. */
export async function resolveGitBashPathAsync(
  options: AsyncGitBashPathOptions = {}
): Promise<string | null> {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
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

/** isGitBashAvailable without blocking the event loop; default calls reuse the 30s single-flight cache. */
export async function isGitBashAvailableAsync(
  options: AsyncGitBashPathOptions = {}
): Promise<boolean> {
  if (isDefaultAsyncProbeOptions(options)) {
    return warmGitBashAvailabilityCache()
  }
  return probeGitBashAvailabilityAsync(options)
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
  const platform = options.platform ?? process.platform
  if (platform !== 'win32' || !isWindowsGitBashShell(shell)) {
    return shell
  }
  const available = await isGitBashAvailableAsync(options)
  return resolveAvailableWindowsTerminalShell(shell, available) ?? shell
}

function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

/** Distinguish Git for Windows install roots from Cygwin/MSYS2 using Git-specific launchers. */
const GIT_FOR_WINDOWS_ROOT_MARKERS = [
  ['usr', 'bin', 'bash.exe'],
  ['cmd', 'git.exe'],
  ['git-bash.exe']
] as const

/** bin/bash.exe launches usr/bin/bash.exe; unknown install names need layout-based detection. */
export function isGitForWindowsBashLauncherPath(
  shellPath: string,
  options: Pick<GitBashPathOptions, 'exists'> = {}
): boolean {
  const normalized = pathWin32.normalize(shellPath)
  if (GIT_FOR_WINDOWS_BASH_LAUNCHER_PATTERN.test(normalized.toLowerCase())) {
    return true
  }
  const binDirectory = pathWin32.dirname(normalized)
  if (
    pathWin32.basename(normalized).toLowerCase() !== 'bash.exe' ||
    pathWin32.basename(binDirectory).toLowerCase() !== 'bin'
  ) {
    return false
  }
  // `usr\bin\bash.exe` lands here too, and is refused because no install root sits inside `usr`.
  const installRoot = pathWin32.dirname(binDirectory)
  const exists = options.exists ?? existsSync
  return GIT_FOR_WINDOWS_ROOT_MARKERS.every((marker) =>
    exists(pathWin32.join(installRoot, ...marker))
  )
}

export function resolveWindowsGitBashShellPath(
  shell: string,
  options: GitBashPathOptions = {}
): string | null {
  const trimmed = shell.trim()
  if (!trimmed) {
    return null
  }
  if (isWindowsGitBashShell(trimmed)) {
    return resolveGitBashPath(options)
  }

  // Accept both spellings used by resolveWindowsShellStartupFamily so launch and quoting agree.
  const shellBasename = pathWin32.basename(trimmed).toLowerCase()
  if (shellBasename !== 'bash.exe' && shellBasename !== 'bash') {
    return null
  }

  if (pathWin32.isAbsolute(trimmed) || trimmed.includes('\\') || trimmed.includes('/')) {
    // Reject stale configured paths before setup commits to a shell the PTY cannot spawn.
    const exists = options.exists ?? existsSync
    if (shellBasename === 'bash') {
      // Git for Windows ships bash.exe; confirm the synthesized extensionless-path target exists.
      const candidate = `${trimmed}.exe`
      return isGitForWindowsBashPath(candidate) && exists(candidate) ? candidate : null
    }
    return isGitForWindowsBashPath(trimmed) && exists(trimmed) ? trimmed : null
  }

  return resolveGitBashPath(options)
}
