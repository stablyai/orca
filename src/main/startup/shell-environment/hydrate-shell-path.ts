import { delimiter, win32 as pathWin32 } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import {
  pendingShellConfiguration,
  windowsDiscovery
} from '../../worker-thread-child-process/windows-discovery'
import type { ShellHydrationFailureReason } from '../../../shared/shell/launch/shell-path-hydration-types'
import { resolveWindowsShellStartupFamily } from '../../../shared/shell/launch/windows-terminal-shell'
import { parseCapturedPath, shellPathProbe } from './shell-path-probe'
import { WindowsShellPathOwnership, createWindowsPathKey } from './windows-shell-path-ownership'
import { bindShellProbeLifetime, spawnShellProbe } from './shell-probe-lifetime'
import { fitWindowsPathSegments } from '../../../shared/shell/launch/windows-path-budget'

// GUI launches miss shell-profile PATH entries; probe the login shell instead of hardcoding every tool directory.

// Loaded profiles measured 6-7s, exceeding 5s. Ten seconds extends Windows terminal/Git gating only for already-slow profiles; POSIX startup remains fire-and-forget.
const SPAWN_TIMEOUT_MS = 10_000

// Share the telemetry failure taxonomy so resolve sites and schema cannot drift.
export type HydrationResult =
  | { ok: true; segments: string[]; failureReason: 'none' }
  | {
      ok: false
      segments: []
      failureReason: Exclude<ShellHydrationFailureReason, 'none'>
    }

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

// Losing transport says nothing about the configured shell. Retry it on the next read.
const workerFailure: HydrationResult = { segments: [], ok: false, failureReason: 'spawn_error' }

function spawnShellAndReadPath(shell: string): Promise<HydrationResult> {
  return new Promise<HydrationResult>((resolve) => {
    const probe = shellPathProbe(shell)
    const decoder = new StringDecoder('utf8')
    let stdout = ''

    let child: ReturnType<typeof spawnShellProbe>
    try {
      child = spawnShellProbe(shell, probe.args, shellProbeEnv(), probe.detached, true)
    } catch {
      // Synchronous spawn failure (for example Store pwsh EPERM) must reach fallback selection.
      resolve(windowsDiscovery ? workerFailure : { ...workerFailure })
      return
    }
    const lifetime = bindShellProbeLifetime(child)

    const cleanup = (): void => {
      clearTimeout(timer)
      child.stdout?.off('data', onStdoutData)
      child.off('error', onError)
      child.off('close', onClose)
      lifetime.release()
    }
    const finish = (result: HydrationResult): void => {
      cleanup()
      resolve(result)
    }

    const timer = setTimeout(() => {
      // Bound slow rc setup so agent discovery can fall back rather than wait forever.
      lifetime.kill()
      finish(
        windowsDiscovery && !child.pid
          ? workerFailure
          : { segments: [], ok: false, failureReason: 'timeout' }
      )
    }, SPAWN_TIMEOUT_MS)

    const onStdoutData = (chunk: Buffer): void => {
      stdout += decoder.write(chunk)
    }

    const onError = (error: Error): void => {
      finish(windowsDiscovery?.abandoned(error) ? workerFailure : { ...workerFailure })
    }

    const onClose = (): void => {
      stdout += decoder.end()
      const segments = parseCapturedPath(stdout, probe.pathDelimiter)
      finish(
        segments.length === 0
          ? { segments: [], ok: false, failureReason: 'empty_path' }
          : { segments, ok: true, failureReason: 'none' }
      )
    }

    child.stdout?.on('data', onStdoutData)
    child.on('error', onError)
    child.on('close', onClose)
  })
}

type HydrateOptions = {
  /** An automatic refresh can join a probe already in progress. */
  force?: boolean | 'if-idle'
  /** Override for tests — defaults to running `spawn` against the real shell. */
  spawner?: (shell: string) => Promise<HydrationResult>
  /** Override for tests — defaults to `pickShell()`. */
  shellOverride?: string | null
}

/** Cache the profile-loading shell probe for this process; force re-probe after tool installation. */
export function hydrateShellPath(options: HydrateOptions = {}): Promise<HydrationResult> {
  const configuring =
    options.shellOverride === undefined && !options.spawner && pendingShellConfiguration()
  if (configuring) {
    return configuring.then((ok) => (ok ? hydrateShellPath(options) : workerFailure))
  }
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
  const spawner = options.spawner ?? spawnShellAndReadPath
  const fallbackShell = options.shellOverride === undefined ? configuredWindowsFallbackShell : null
  const probe = probeQueue.then(async () => {
    if (platform === 'win32') {
      windowsPathOwnership.restore(process.env)
    }
    const result = await spawner(shell)
    if (
      result !== workerFailure &&
      !result.ok &&
      result.failureReason === 'spawn_error' &&
      fallbackShell
    ) {
      return spawner(fallbackShell)
    }
    return result
  })
  // Rejected profiles must not block later refreshes or shell changes.
  probeQueue = probe.then(
    () => undefined,
    () => undefined
  )
  const hydration: Promise<HydrationResult> = probe.then((result) => {
    if (
      platform === 'win32' &&
      options.shellOverride === undefined &&
      (configurationVersion !== windowsShellConfigurationVersion ||
        (!options.spawner && pendingShellConfiguration()))
    ) {
      if (cached === entry) {
        cached = null
      }
      return hydrateShellPath()
    }
    return result
  })
  const entry = { result: hydration, pending: true }
  cached = entry
  void hydration.then(
    (result) => {
      if (result === workerFailure && cached === entry) {
        cached = null
      }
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
  const seenShell = new Set<string>()
  const shellSegments = segments.filter((segment) => {
    const key = pathKey(segment)
    return !seenShell.has(key) && Boolean(seenShell.add(key))
  })
  const shellSegmentSet = new Set(shellSegments.map(pathKey))
  const existing = new Set(currentSegments.map(pathKey))
  const merged = [
    ...shellSegments,
    ...currentSegments.filter((segment) => !shellSegmentSet.has(pathKey(segment)))
  ]
  const retained =
    process.platform === 'win32' ? fitWindowsPathSegments(merged, { env: process.env }) : merged
  const next = retained.join(pathDelimiter)
  if (next === current) {
    return []
  }
  const retainedKeys = new Set(retained.map(pathKey))
  const added = shellSegments.filter(
    (segment) => !existing.has(pathKey(segment)) && retainedKeys.has(pathKey(segment))
  )
  // Shell ordering must override seeded fallbacks that may resolve stale CLIs.
  if (process.platform === 'win32') {
    windowsPathOwnership.apply(process.env, next)
  } else {
    process.env.PATH = next
  }
  return added
}
