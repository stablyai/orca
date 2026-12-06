import { existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { win32 as pathWin32 } from 'node:path'
import {
  resolveAvailableWindowsTerminalShell,
  WINDOWS_GIT_BASH_SHELL
} from '../../../shared/shell/launch/windows-terminal-shell'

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

function readEnv(env: NodeJS.ProcessEnv, names: string[]): string | undefined {
  for (const name of names) {
    const value = env[name]
    if (value) {
      return value
    }
  }
  return undefined
}

function normalizePathSegment(segment: string): string {
  const trimmed = segment.trim()
  return trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed
}

function pushCandidate(
  candidates: string[],
  seen: Set<string>,
  candidate: string | undefined
): void {
  if (!candidate) {
    return
  }
  const normalized = pathWin32.normalize(candidate)
  const key = normalized.toLowerCase()
  if (!seen.has(key)) {
    seen.add(key)
    candidates.push(normalized)
  }
}

export function getGitBashCandidatePaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const candidates: string[] = []
  const seen = new Set<string>()
  const roots = [
    readEnv(env, ['ProgramFiles', 'PROGRAMFILES']),
    readEnv(env, ['ProgramW6432', 'PROGRAMW6432']),
    readEnv(env, ['ProgramFiles(x86)', 'PROGRAMFILES(X86)']),
    readEnv(env, ['LOCALAPPDATA', 'LocalAppData'])
  ]

  for (const root of roots) {
    if (!root) {
      continue
    }
    pushCandidate(candidates, seen, pathWin32.join(root, 'Git', 'bin', 'bash.exe'))
    pushCandidate(candidates, seen, pathWin32.join(root, 'Git', 'usr', 'bin', 'bash.exe'))
    pushCandidate(candidates, seen, pathWin32.join(root, 'Programs', 'Git', 'bin', 'bash.exe'))
    pushCandidate(
      candidates,
      seen,
      pathWin32.join(root, 'Programs', 'Git', 'usr', 'bin', 'bash.exe')
    )
  }
  // Scoop puts only its shims dir on PATH and records the real root here.
  const gitInstallRoot = readEnv(env, ['GIT_INSTALL_ROOT'])
  if (gitInstallRoot) {
    pushCandidate(candidates, seen, pathWin32.join(gitInstallRoot, 'bin', 'bash.exe'))
  }

  const pathValue = readEnv(env, ['Path', 'PATH'])
  if (pathValue) {
    for (const rawSegment of pathValue.split(pathWin32.delimiter)) {
      const segment = normalizePathSegment(rawSegment)
      if (!segment) {
        continue
      }
      const directBashCandidate = pathWin32.join(segment, 'bash.exe')
      if (isGitForWindowsBashPath(directBashCandidate)) {
        pushCandidate(candidates, seen, directBashCandidate)
      }

      const basename = pathWin32.basename(segment).toLowerCase()
      const parent = pathWin32.dirname(segment)
      const parentBasename = pathWin32.basename(parent).toLowerCase()
      if (basename === 'cmd' && (parentBasename === 'git' || parentBasename === 'portablegit')) {
        pushCandidate(candidates, seen, pathWin32.join(parent, 'bin', 'bash.exe'))
        pushCandidate(candidates, seen, pathWin32.join(parent, 'usr', 'bin', 'bash.exe'))
      } else if (basename === 'shims' && parentBasename === 'scoop') {
        const scoopGitRoot = pathWin32.join(parent, 'apps', 'git', 'current')
        pushCandidate(candidates, seen, pathWin32.join(scoopGitRoot, 'bin', 'bash.exe'))
      } else if (basename === 'git' || basename === 'portablegit') {
        pushCandidate(candidates, seen, pathWin32.join(segment, 'bin', 'bash.exe'))
        pushCandidate(candidates, seen, pathWin32.join(segment, 'usr', 'bin', 'bash.exe'))
      }
    }
  }

  return candidates
}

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
  cachedGitBashAvailability = { available, checkedAt: Date.now() }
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
  gitBashProbeInFlight ??= isGitBashAvailableAsync().finally(() => {
    gitBashProbeInFlight = null
  })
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

/** isGitBashAvailable without blocking the event loop, for reads a paired client makes. */
export async function isGitBashAvailableAsync(
  options: AsyncGitBashPathOptions = {}
): Promise<boolean> {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
    return false
  }
  const available = (await resolveGitBashPathAsync(options)) !== null
  if (isDefaultAsyncProbeOptions(options)) {
    cachedGitBashAvailability = { available, checkedAt: Date.now() }
  }
  return available
}

/** Resolve a saved `git-bash` preference from the non-blocking availability cache. */
export function resolveCachedWindowsTerminalShell(
  shell: string | undefined,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (platform !== 'win32' || shell?.trim() !== WINDOWS_GIT_BASH_SHELL) {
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
  if (platform !== 'win32' || shell?.trim() !== WINDOWS_GIT_BASH_SHELL) {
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

// Scoop installs Git as `apps\git\<version>` under its root and links `apps\git\current` to it.
const GIT_FOR_WINDOWS_ROOT = String.raw`(?:^|\\)(?:git|portablegit|apps\\git\\(?:current|\d[^\\]*))`
const GIT_FOR_WINDOWS_BASH_PATTERN = new RegExp(
  String.raw`${GIT_FOR_WINDOWS_ROOT}(?:\\usr)?\\bin\\bash\.exe$`
)
const GIT_FOR_WINDOWS_BASH_LAUNCHER_PATTERN = new RegExp(
  String.raw`${GIT_FOR_WINDOWS_ROOT}\\bin\\bash\.exe$`
)

export function isGitForWindowsBashPath(shellPath: string): boolean {
  return GIT_FOR_WINDOWS_BASH_PATTERN.test(pathWin32.normalize(shellPath).toLowerCase())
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
  if (trimmed === WINDOWS_GIT_BASH_SHELL) {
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

export function isWindowsGitBashShellPath(shellPath: string): boolean {
  return isGitForWindowsBashPath(shellPath)
}
