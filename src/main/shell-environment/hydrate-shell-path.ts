import { win32 as pathWin32 } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import {
  pendingShellConfiguration,
  windowsDiscovery
} from '../worker-thread-child-process/windows-discovery'
import type { ShellHydrationFailureReason } from '#shared/shell/launch/shell-path-hydration-types'
import { resolveWindowsShellStartupFamily } from '#shared/shell/launch/windows-terminal-shell'
import { parseCapturedPath, SHELL_PATH_DELIMITER, shellPathProbe } from './shell-path-probe'
import { WindowsShellPathOwnership, mergeShellPathSegments } from './windows-shell-path-ownership'
import { bindShellProbeLifetime, spawnShellProbe } from './shell-probe-lifetime'

// GUI launches miss shell-profile PATH entries; probe the login shell instead of hardcoding every tool directory.

// Loaded profiles measured 6-7s, exceeding 5s. Ten seconds extends Windows terminal/Git gating only for already-slow profiles; POSIX startup remains fire-and-forget.
const SPAWN_TIMEOUT_MS = 10_000

// Share the telemetry failure taxonomy so resolve sites and schema cannot drift.
export type HydrationResult =
  | { ok: true; segments: string[]; rawPath?: string; failureReason: 'none' }
  | {
      ok: false
      segments: []
      rawPath?: string
      failureReason: Exclude<ShellHydrationFailureReason, 'none'>
    }

type CachedHydration = {
  result: Promise<HydrationResult>
  pending: boolean
  failed?: boolean
  /** Set on the one passive retry: the failed read, which answers unforced reads until the retry settles. */
  retryOf?: Promise<HydrationResult>
}

let cached: CachedHydration | null = null
let probeQueue = Promise.resolve()
let probesStarted = 0
let newestSuccess: { start: number; result: HydrationResult } | null = null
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
  newestSuccess = null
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

    let settled = false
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
      if (settled) {
        lifetime.kill()
        cleanup()
        return
      }
      // Bound slow rc setup so agent discovery can fall back rather than wait forever.
      lifetime.kill()
      finish(
        windowsDiscovery && !child.pid
          ? workerFailure
          : { segments: [], ok: false, failureReason: 'timeout' }
      )
    }, SPAWN_TIMEOUT_MS)

    const onStdoutData = (chunk: Buffer): void => {
      // Read on once settled: closing the pipe would end programs that write to it.
      if (settled) {
        return
      }
      const unseen = Math.max(0, stdout.length - SHELL_PATH_DELIMITER.length)
      stdout += decoder.write(chunk)
      // Parse only once a delimiter arrives: a long banner would be scanned again for every chunk.
      if (process.platform === 'win32' || !stdout.includes(SHELL_PATH_DELIMITER, unseen)) {
        return
      }
      const captured = parseCapturedPath(stdout, probe.pathDelimiter)
      if (captured.segments.length > 0) {
        // Programs the rc started can hold the pipe; the time limit still ends those left by then.
        settled = true
        timer.unref()
        lifetime.unref()
        resolve({ ...captured, ok: true, failureReason: 'none' })
      }
    }

    const onError = (error: Error): void => {
      finish(windowsDiscovery?.abandoned(error) ? workerFailure : { ...workerFailure })
    }

    const onClose = (): void => {
      stdout += decoder.end()
      const captured = parseCapturedPath(stdout, probe.pathDelimiter)
      if (captured.segments.length === 0) {
        finish({ ...captured, segments: [], ok: false, failureReason: 'empty_path' })
        return
      }
      finish({ ...captured, ok: true, failureReason: 'none' })
    }

    child.stdout?.on('data', onStdoutData)
    child.on('error', onError)
    child.on('close', onClose)
  })
}

export type ShellPathForce = boolean | 'if-idle' | 'if-failed'

type HydrateOptions = {
  /** An automatic refresh can join a probe already in progress, or retry a failed read once. */
  force?: ShellPathForce
  /** Override for tests — defaults to running `spawn` against the real shell. */
  spawner?: (shell: string) => Promise<HydrationResult>
  /** Override for tests — defaults to `resolveProfileLoadingShell()`. */
  shellOverride?: string | null
}

/** Cache the profile-loading shell probe for this process; force re-probe after tool installation. */
export function hydrateShellPath(options: HydrateOptions = {}): Promise<HydrationResult> {
  const configuring =
    options.shellOverride === undefined && !options.spawner && pendingShellConfiguration()
  if (configuring) {
    return configuring.then((ok) => (ok ? hydrateShellPath(options) : workerFailure))
  }
  if (cached && !options.force) {
    return (cached.pending && cached.retryOf) || cached.result
  }
  if (
    cached &&
    ((options.force === 'if-idle' && cached.pending) ||
      (options.force === 'if-failed' && (!cached.failed || cached.retryOf)))
  ) {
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
  const start = ++probesStarted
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
  // A passive retry (never on Windows, whose PATH ownership needs the queue) must not delay an explicit refresh.
  if (options.force !== 'if-failed') {
    // Rejected profiles must not block later refreshes or shell changes.
    probeQueue = probe.then(
      () => undefined,
      () => undefined
    )
  }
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
    // A late passive retry must not put its older PATH ahead of a newer successful read.
    if (newestSuccess && newestSuccess.start > start) {
      return newestSuccess.result
    }
    if (result.ok) {
      newestSuccess = { start, result }
    }
    return result
  })
  const entry: CachedHydration = {
    result: hydration,
    pending: true,
    retryOf: options.force === 'if-failed' ? cached?.result : undefined
  }
  cached = entry
  void hydration.then(
    (result) => {
      if (result === workerFailure && cached === entry) {
        cached = null
      }
      entry.pending = false
      entry.failed = !result.ok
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
  return mergeShellPathSegments(segments, windowsPathOwnership)
}
