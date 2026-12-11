import { delimiter, win32 as pathWin32 } from 'node:path'
import { resolveWindowsShellStartupFamily } from '../../../shared/shell/launch/windows-terminal-shell'
import { spawnShellAndReadPath, type HydrationResult } from './shell-path-probe'
import { WindowsShellPathOwnership, createWindowsPathKey } from './windows-shell-path-ownership'

// GUI launches miss shell-profile PATH entries; probe the login shell instead of hardcoding every tool directory.

export type { HydrationResult }

let cached: { result: Promise<HydrationResult>; pending: boolean } | null = null
let probeQueue = Promise.resolve()
// Snapshot before main-body seeding: nvm may prefer seeded node over its default alias. Capture Windows Path casing too, including Git Bash nvm layouts.
const LAUNCH_PATH_KEY =
  process.platform === 'win32' && process.env.Path !== undefined ? 'Path' : 'PATH'
const LAUNCH_PATH = process.env[LAUNCH_PATH_KEY] ?? null
// Allow heavy rc files to recognize the probe and skip multiplexers/prompts.
export const PROBE_MARKER_ENV_VAR = 'ORCA_SHELL_PATH_PROBE'
let launchPathOverride: { key: string; value: string } | null = null
let configuredWindowsShell = 'powershell.exe'
let configuredWindowsGitBashPath: string | null = null
let configuredWindowsFallbackShell: string | null = null
let windowsShellConfigurationVersion = 0
const windowsPathOwnership = new WindowsShellPathOwnership()

/** @internal - tests need a clean hydration cache between cases. */
export function _resetHydrateShellPathCache(): void {
  cached = null
  probeQueue = Promise.resolve()
  launchPathOverride = null
  configuredWindowsShell = 'powershell.exe'
  configuredWindowsGitBashPath = null
  configuredWindowsFallbackShell = null
  windowsShellConfigurationVersion = 0
  windowsPathOwnership.reset()
}

export function resolveProfileLoadingShell(): string | null {
  if (process.platform === 'win32') {
    const family = resolveWindowsShellStartupFamily(configuredWindowsShell)
    if (family === 'cmd') {
      return null
    }
    if (family === 'posix') {
      return configuredWindowsGitBashPath
    }
    const basename = pathWin32.basename(configuredWindowsShell).toLowerCase()
    return basename === 'powershell.exe' || basename === 'pwsh.exe' ? configuredWindowsShell : null
  }
  const shell = process.env.SHELL
  return shell?.length ? shell : process.platform === 'darwin' ? '/bin/zsh' : '/bin/bash'
}

export const resolveProfileLoadingFallbackShell = (): string | null =>
  configuredWindowsFallbackShell

function isLaunchPathKey(name: string, key: string): boolean {
  return process.platform === 'win32' ? name.toLowerCase() === key.toLowerCase() : name === key
}

function applyLaunchPath(env: NodeJS.ProcessEnv, key: string, value: string | null): void {
  if (value === null) {
    return
  }
  // Windows env names ignore case; remove alternate spellings from this plain object.
  for (const name of Object.keys(env)) {
    if (name !== key && isLaunchPathKey(name, key)) {
      delete env[name]
    }
  }
  env[key] = value
}

/** Copy `env` with Orca's launch PATH, so profiles add their entries to a clean PATH, not Orca's merged one. */
export function withLaunchPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next = { ...env }
  applyLaunchPath(
    next,
    launchPathOverride?.key ?? LAUNCH_PATH_KEY,
    launchPathOverride?.value ?? LAUNCH_PATH
  )
  return next
}

function shellProbeEnv(): NodeJS.ProcessEnv {
  return withLaunchPath({ ...process.env, [PROBE_MARKER_ENV_VAR]: '1' })
}

/** Run a synchronous launcher without passing Orca's seeded PATH to its child. */
export function runWithLaunchPath<T>(action: () => T): T {
  const key = launchPathOverride?.key ?? LAUNCH_PATH_KEY
  const value = launchPathOverride?.value ?? LAUNCH_PATH
  if (value === null) {
    return action()
  }
  const previous = Object.entries(process.env).filter(([name]) => isLaunchPathKey(name, key))
  applyLaunchPath(process.env, key, value)
  try {
    return action()
  } finally {
    for (const name of Object.keys(process.env)) {
      if (isLaunchPathKey(name, key)) {
        delete process.env[name]
      }
    }
    for (const [name, previousValue] of previous) {
      process.env[name] = previousValue
    }
  }
}

type HydrateOptions = {
  /** An automatic refresh can join a probe already in progress. */
  force?: boolean | 'if-idle'
  /** Override for tests — defaults to running `spawn` against the real shell. */
  spawner?: (shell: string) => Promise<HydrationResult>
  /** Override for tests — defaults to `pickShell()`. */
  shellOverride?: string | null
}

/** Seed the default shell PATH cache from a unified login-shell env capture so boot avoids spawning a second shell. */
export function seedHydratedShellPath(result: Promise<HydrationResult>): boolean {
  if (cached !== null) {
    return false
  }
  const entry = { result, pending: true }
  cached = entry
  void result.then(
    (resolved) => {
      if (cached !== entry) {
        return
      }
      entry.pending = false
      if (!resolved.ok) {
        cached = null
      }
    },
    () => {
      if (cached === entry) {
        cached = null
      }
    }
  )
  return true
}

/** Cache the profile-loading shell probe for this process; force re-probe after tool installation. */
export function hydrateShellPath(options: HydrateOptions = {}): Promise<HydrationResult> {
  if (cached && (!options.force || (options.force === 'if-idle' && cached.pending))) {
    return cached.result
  }
  const platform = process.platform
  const configurationVersion = windowsShellConfigurationVersion
  const shell =
    options.shellOverride !== undefined ? options.shellOverride : resolveProfileLoadingShell()
  if (!shell) {
    const result = Promise.resolve<HydrationResult>({
      segments: [],
      ok: false,
      failureReason: 'no_shell'
    })
    cached = { result, pending: false }
    return result
  }
  const spawner =
    options.spawner ??
    ((targetShell: string) => spawnShellAndReadPath(targetShell, shellProbeEnv()))
  const fallbackShell = options.shellOverride === undefined ? configuredWindowsFallbackShell : null
  const probe = probeQueue.then(async () => {
    if (platform === 'win32') {
      windowsPathOwnership.restore(process.env)
    }
    const result = await spawner(shell)
    if (!result.ok && result.failureReason === 'spawn_error' && fallbackShell) {
      return spawner(fallbackShell)
    }
    return result
  })
  // Rejected profiles must not block later refreshes or shell changes.
  probeQueue = probe.then(
    () => undefined,
    () => undefined
  )
  const hydration = probe.then((result) => {
    if (
      platform === 'win32' &&
      options.shellOverride === undefined &&
      configurationVersion !== windowsShellConfigurationVersion
    ) {
      return hydrateShellPath()
    }
    return result
  })
  const entry = { result: hydration, pending: true }
  cached = entry
  void hydration.then(
    () => {
      entry.pending = false
    },
    () => {
      if (cached === entry) {
        cached = null
      }
    }
  )
  return hydration
}

export function configureWindowsShellPathHydration(
  shell: string | null | undefined,
  gitBashPath: string | null = null,
  fallbackShell: string | null = null
): void {
  const next = shell?.trim() || 'powershell.exe'
  if (
    next === configuredWindowsShell &&
    gitBashPath === configuredWindowsGitBashPath &&
    fallbackShell === configuredWindowsFallbackShell
  ) {
    return
  }
  windowsPathOwnership.restore(process.env)
  configuredWindowsShell = next
  configuredWindowsGitBashPath = gitBashPath
  configuredWindowsFallbackShell = fallbackShell
  windowsShellConfigurationVersion += 1
  cached = null
}

function uniquePathSegments(segments: string[], pathKey: (segment: string) => string): string[] {
  const seen = new Set<string>()
  return segments.filter((segment) => {
    const key = pathKey(segment)
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

/** Shell order wins over seeded PATH; report newly added segments for diagnostics. */
export function mergePathSegments(segments: string[]): string[] {
  if (segments.length === 0) {
    return []
  }
  if (process.platform === 'win32') {
    windowsPathOwnership.restore(process.env)
  }
  const current = process.env.PATH ?? process.env.Path ?? ''
  const pathDelimiter = process.platform === 'win32' ? pathWin32.delimiter : delimiter
  const currentSegments = current.split(pathDelimiter).filter(Boolean)
  const pathKey =
    process.platform === 'win32' ? createWindowsPathKey() : (segment: string): string => segment
  const shellSegments = uniquePathSegments(segments, pathKey)
  const shellSegmentSet = new Set(shellSegments.map(pathKey))
  const existing = new Set(currentSegments.map(pathKey))
  const added = shellSegments.filter((segment) => !existing.has(pathKey(segment)))
  const merged = [
    ...shellSegments,
    ...currentSegments.filter((segment) => !shellSegmentSet.has(pathKey(segment)))
  ]
  const next = merged.join(pathDelimiter)
  if (next === current) {
    return []
  }
  // Shell ordering must override seeded fallbacks that may resolve stale CLIs.
  if (process.platform === 'win32') {
    windowsPathOwnership.apply(process.env, next)
  } else {
    process.env.PATH = next
  }
  return added
}
