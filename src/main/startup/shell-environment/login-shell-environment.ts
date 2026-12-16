import { createHash } from 'node:crypto'
import { delimiter } from 'node:path'
import { pendingShellConfiguration, shellSelectionGeneration } from './windows-shell-configuration'
import { windowsDiscovery } from '../../worker-thread-child-process/windows-discovery'
import { shellProbe, parsePosixEnvironment, parsePowerShellEnvironment } from './login-shell-probe'
import {
  PROBE_MARKER_ENV_VAR,
  resolveProfileLoadingFallbackShell,
  resolveProfileLoadingShell,
  withLaunchPath
} from './hydrate-shell-path'
import { shellProbeDetached } from './shell-path-probe'
import { bindShellProbeLifetime, spawnShellProbe } from './shell-probe-lifetime'

const SPAWN_TIMEOUT_MS = 5000

export type LoginShellEnvironmentCapture = {
  status: 'captured' | 'fallback'
  env: NodeJS.ProcessEnv
}

type CachedEnvironment = {
  /** The last good result: a process-env fallback stays only until a capture replaces it. */
  last?: LoginShellEnvironmentCapture
  /** 0 process env, 1 fallback-shell capture, 2 primary-shell capture; a lower rank never replaces a higher one. */
  lastRank: 0 | 1 | 2
  /** When the newest finished run started; an older run finishing later is ignored. */
  attemptedAt: number
  timeoutUntil?: number
  running?: { capture: Promise<LoginShellEnvironmentCapture>; startedAt: number }
}

const environmentCache = new Map<string, CachedEnvironment>()
const MAX_CACHED_ENVIRONMENTS = 8
/** Moves whenever a cached capture is replaced or dropped. */
let cacheRevision = 0

/** Lets a reader of the cached capture tell, synchronously, that what it read is still current. */
export function loginShellEnvironmentRevision(): number {
  return cacheRevision
}

function cachedEnvironment(key: string): CachedEnvironment {
  const existing = environmentCache.get(key)
  if (existing) {
    return existing
  }
  while (environmentCache.size >= MAX_CACHED_ENVIRONMENTS) {
    const oldest = environmentCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    environmentCache.delete(oldest)
    cacheRevision++
  }
  const entry: CachedEnvironment = { attemptedAt: -Infinity, lastRank: 0 }
  environmentCache.set(key, entry)
  return entry
}

function processEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

function spawnShellAndReadEnvironment(
  shell: string,
  env: NodeJS.ProcessEnv,
  onTimeout: () => void,
  timeoutMs = SPAWN_TIMEOUT_MS
): Promise<NodeJS.ProcessEnv | null> {
  const args = shellProbe(shell)
  if (!args) {
    return Promise.resolve(null)
  }
  return new Promise((resolve, reject) => {
    let settled = false
    const chunks: Buffer[] = []
    const hadProbeMarker = env[PROBE_MARKER_ENV_VAR] !== undefined
    const childEnv = hadProbeMarker ? env : { ...env, [PROBE_MARKER_ENV_VAR]: '1' }
    const child = spawnShellProbe(shell, args, childEnv, shellProbeDetached())
    const lifetime = bindShellProbeLifetime(child)
    const finish = (value: NodeJS.ProcessEnv | null): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      lifetime.release()
      resolve(value)
    }
    const timer = setTimeout(() => {
      onTimeout()
      lifetime.kill()
      finish(null)
    }, timeoutMs)
    child.stdout?.on('error', () => finish(null))
    child.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.on('error', (error) => {
      if (windowsDiscovery?.abandoned(error)) {
        reject(error)
      }
      finish(null)
    })
    child.on('close', () => {
      const output = Buffer.concat(chunks)
      const parsed =
        process.platform === 'win32'
          ? parsePowerShellEnvironment(output)
          : parsePosixEnvironment(output)
      if (parsed && !hadProbeMarker) {
        delete parsed[PROBE_MARKER_ENV_VAR]
      }
      finish(parsed)
    })
  })
}

/** Shell PATH order first, then Orca's own entries the shell lacks, so nothing reachable before goes missing. */
function keepOrcaPathEntries(
  captured: NodeJS.ProcessEnv,
  orcaEnv: NodeJS.ProcessEnv
): NodeJS.ProcessEnv {
  const segments = [captured.PATH, orcaEnv.PATH].flatMap((value) => value?.split(delimiter) ?? [])
  return { ...captured, PATH: [...new Set(segments.filter(Boolean))].join(delimiter) }
}

export type ResolveLoginShellEnvironmentOptions = {
  /** Reads the last capture or process fallback without starting or awaiting shell work. */
  cachedOnly?: boolean
  /** Only a run that started at or after this time answers, running or finished; one is started if none has. */
  startedAfter?: number
  /** Serves the last result, rerunning the shell in the background once the last run is older. */
  refreshAfterMs?: number
  /** A captured env is kept for good; only a fallback is rerun after `refreshAfterMs`. */
  keepCaptured?: boolean
  shellOverride?: string | null
  env?: NodeJS.ProcessEnv
  /** Per-shell probe budget; defaults to 5 s. */
  timeoutMs?: number
  spawner?: (shell: string, env: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv | null>
}

/** Capture terminal-shell environment or process fallback; cache by shell/environment and let newest-started completed runs win. */
export function captureLoginShellEnvironment(
  options: ResolveLoginShellEnvironmentOptions = {}
): Promise<LoginShellEnvironmentCapture> {
  const configuring =
    !options.cachedOnly &&
    options.shellOverride === undefined &&
    !options.spawner &&
    pendingShellConfiguration()
  if (configuring) {
    return configuring.then(
      (ok): Promise<LoginShellEnvironmentCapture> | LoginShellEnvironmentCapture =>
        ok
          ? captureLoginShellEnvironment(options)
          : { status: 'fallback', env: processEnvironment(options.env) }
    )
  }
  const shell =
    options.shellOverride !== undefined ? options.shellOverride : resolveProfileLoadingShell()
  const fallback = options.shellOverride === undefined ? resolveProfileLoadingFallbackShell() : null
  const env = processEnvironment(options.env)
  const fellBack: LoginShellEnvironmentCapture = { status: 'fallback', env }
  // process.env PATH already holds the profile's entries (hydrateShellPath); rerunning rc files on it doubles them.
  const fromLaunchPath = options.env === undefined && process.platform !== 'win32'
  if (!shell) {
    return Promise.resolve(fellBack)
  }
  const envKey =
    options.env === undefined
      ? ''
      : createHash('sha256')
          .update(JSON.stringify(Object.entries(env).sort(([a], [b]) => a.localeCompare(b))))
          .digest('hex')
  const entry = cachedEnvironment(`${shell}\0${fallback ?? ''}\0${envKey}`)
  const run = (): Promise<LoginShellEnvironmentCapture> => {
    const generation = shellSelectionGeneration
    const changed = (): boolean =>
      options.shellOverride === undefined &&
      !options.spawner &&
      generation !== shellSelectionGeneration
    const startedAt = Date.now()
    const probeEnv = fromLaunchPath ? withLaunchPath(env) : env
    let timedOut = false
    const onTimeout = (): void => {
      timedOut = true
    }
    const spawner =
      options.spawner ??
      ((probeShell: string, probeEnv: NodeJS.ProcessEnv) =>
        spawnShellAndReadEnvironment(probeShell, probeEnv, onTimeout, options.timeoutMs))
    let fromFallbackShell = false
    const probe = spawner(shell, probeEnv)
      .then(async (environment): Promise<LoginShellEnvironmentCapture> => {
        const captured = environment ?? (fallback ? await spawner(fallback, probeEnv) : null)
        if (!captured) {
          return fellBack
        }
        fromFallbackShell = !environment
        return {
          status: 'captured',
          env: fromLaunchPath ? keepOrcaPathEntries(captured, env) : captured
        }
      })
      .catch(() => fellBack)
    const capture = probe.then((result) => {
      if (!changed()) {
        return result
      }
      if (entry.running?.capture === capture) {
        entry.running = undefined
      }
      return captureLoginShellEnvironment(options)
    })
    entry.running = { capture, startedAt }
    void capture.then((result) => {
      if (entry.running?.capture === capture) {
        entry.running = undefined
      }
      if (changed() || startedAt < entry.attemptedAt) {
        return
      }
      entry.attemptedAt = startedAt
      entry.timeoutUntil =
        windowsDiscovery && timedOut && result.status === 'fallback'
          ? startedAt + 60_000
          : undefined
      const rank = result.status !== 'captured' ? 0 : fromFallbackShell ? 1 : 2
      if (rank >= entry.lastRank) {
        entry.last = result
        entry.lastRank = rank
        cacheRevision++
      }
    })
    return capture
  }
  const { running, last } = entry
  if (options.cachedOnly) {
    return Promise.resolve(last ?? fellBack)
  }
  if (options.startedAfter !== undefined) {
    if (running && running.startedAt >= options.startedAfter) {
      return running.capture
    }
    // Strictly later: a same-millisecond run may predate the request.
    return last && entry.attemptedAt > options.startedAfter ? Promise.resolve(last) : run()
  }
  if (!last) {
    return running?.capture ?? run()
  }
  const stale =
    options.refreshAfterMs !== undefined &&
    Date.now() >= (entry.timeoutUntil ?? 0) &&
    Date.now() - entry.attemptedAt >= options.refreshAfterMs &&
    !(options.keepCaptured && last.status === 'captured')
  if (stale && !running) {
    void run()
  }
  return Promise.resolve(last)
}

export function resolveLoginShellEnvironment(
  options: ResolveLoginShellEnvironmentOptions = {}
): Promise<NodeJS.ProcessEnv> {
  return captureLoginShellEnvironment(options).then((capture) => capture.env)
}
