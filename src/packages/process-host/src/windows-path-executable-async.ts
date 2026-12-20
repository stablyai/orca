import { win32 } from 'node:path'
import {
  absoluteWindowsPathEntries,
  candidateExtension,
  candidateNames,
  getCacheEpoch,
  getExecutableCacheEntry,
  isBareWindowsExecutable,
  resolveWindowsPathEnv,
  setExecutableCacheEntry
} from './windows-path-executable'
import {
  DEFAULT_MAX_CONCURRENT_PROBES,
  probeFileInWorker,
  type IsolatedProbeHandle
} from './windows-path-probe-worker'
import {
  TIMED_OUT,
  clearStalledDirProbeState,
  getActiveProbeBudget,
  isDirStalled,
  normalizeWindowsDirKey,
  probeInDirectoryWithTimeout,
  type DirProbeConfig
} from './windows-path-stalled-dirs'
import { windowsSystem32Binary } from './windows-system-binary'

const DEFAULT_PROBE_TIMEOUT_MS = 2_000
const DEFAULT_SLOW_PROBE_LOG_THRESHOLD_MS = 500
const DEFAULT_STALLED_DIR_TTL_MS = 60_000

export type WindowsPathSlowProbeEvent = {
  program: string
  pathEntryIndex: number
  extension: string
  durationMs: number
  timedOut: boolean
}

export type ResolveWindowsPathExecutableAsyncOptions = {
  now?: () => number
  cache?: boolean
  probeTimeoutMs?: number
  stalledDirTtlMs?: number
  maxConcurrentProbes?: number
  slowProbeLogThresholdMs?: number
  onSlowProbe?: (event: WindowsPathSlowProbeEvent) => void
  signal?: AbortSignal
}

type ProbeOutcome = { resolved: string | null; hadTimeout: boolean }

const inFlightLookups = new Map<string, Promise<string | null>>()

export function clearAsyncExecutableResolutionState(): void {
  inFlightLookups.clear()
  clearStalledDirProbeState()
}

export function deleteInFlightExecutableLookup(cacheKey: string): void {
  inFlightLookups.delete(cacheKey)
}

function defaultLogSlowProbe(event: WindowsPathSlowProbeEvent): void {
  console.warn(
    `[process-host] slow Windows PATH probe: program=${event.program} entryIndex=${event.pathEntryIndex} ext=${event.extension || 'exact'} durationMs=${Math.round(event.durationMs)} timedOut=${event.timedOut}`
  )
}

function guardIsFileAsync(
  isFileAsync: (filePath: string) => Promise<boolean>
): (filePath: string) => IsolatedProbeHandle {
  return (filePath) => ({
    promise: Promise.resolve()
      .then(() => isFileAsync(filePath))
      .catch(() => false),
    markTimedOut: () => {}
  })
}

const abortError = (): Error =>
  Object.assign(new Error('Windows PATH resolution aborted'), { name: 'AbortError' })

// Aborting a caller only rejects that caller; the shared in-flight lookup keeps running.
function withCallerSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal || signal.aborted) {
    return signal?.aborted ? Promise.reject(abortError()) : promise
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

async function probeWindowsPathAsync(
  program: string,
  pathValue: string,
  env: NodeJS.ProcessEnv,
  cfg: DirProbeConfig,
  options?: ResolveWindowsPathExecutableAsyncOptions
): Promise<ProbeOutcome> {
  const names = candidateNames(program)
  const slowThreshold = options?.slowProbeLogThresholdMs ?? DEFAULT_SLOW_PROBE_LOG_THRESHOLD_MS
  const onSlowProbe = options?.onSlowProbe ?? defaultLogSlowProbe
  let hadTimeout = false
  // Entry index -1 is System32, probed after every trusted absolute PATH entry.
  const groups: [number, string][] = [...absoluteWindowsPathEntries(pathValue).entries(), [-1, '']]
  for (const [index, entry] of groups) {
    const dirKey = normalizeWindowsDirKey(
      index === -1 ? win32.dirname(windowsSystem32Binary(names[0], env)) : entry
    )
    if (cfg.trackDirs && isDirStalled(dirKey, cfg.readNow())) {
      hadTimeout = true
      continue
    }
    for (const name of names) {
      const candidate = index === -1 ? windowsSystem32Binary(name, env) : win32.join(entry, name)
      const startedAt = Date.now()
      const result = await probeInDirectoryWithTimeout(dirKey, candidate, cfg)
      const durationMs = Date.now() - startedAt
      if (result === TIMED_OUT || durationMs >= slowThreshold) {
        onSlowProbe({
          program,
          pathEntryIndex: index,
          extension: candidateExtension(candidate),
          durationMs,
          timedOut: result === TIMED_OUT
        })
      }
      if (result === TIMED_OUT) {
        // Skip remaining extensions in this stalled directory and fall through to later PATH entries.
        hadTimeout = true
        break
      }
      if (result) {
        return { resolved: candidate, hadTimeout }
      }
    }
  }
  return { resolved: null, hadTimeout }
}

export async function resolveWindowsPathExecutableIfPresentAsync(
  program: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFileAsync?: (filePath: string) => Promise<boolean>,
  options?: ResolveWindowsPathExecutableAsyncOptions
): Promise<string | null> {
  if (platform !== 'win32' || !isBareWindowsExecutable(program)) {
    return program
  }
  if (options?.signal?.aborted) {
    throw abortError()
  }
  const isDefaultProbe = isFileAsync === undefined
  const useCache = options?.cache ?? isDefaultProbe
  const readNow = options?.now ?? Date.now
  const { pathValue, systemRoot } = resolveWindowsPathEnv(env)
  const cacheKey = useCache ? `${program}\0${pathValue}\0${systemRoot}` : ''
  const epoch = getCacheEpoch()

  if (useCache) {
    const cached = getExecutableCacheEntry(cacheKey)
    // Trust warm cache hits without an async stat so routine Git commands pay no thread-pool hop.
    if (cached !== undefined && readNow() < cached.expiresAt) {
      return cached.resolved
    }
    const inFlight = inFlightLookups.get(cacheKey)
    if (inFlight !== undefined) {
      return withCallerSignal(inFlight, options?.signal)
    }
  }

  const cfg: DirProbeConfig = {
    probeFile: isDefaultProbe ? probeFileInWorker : guardIsFileAsync(isFileAsync),
    timeoutMs: options?.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
    stalledDirTtlMs: options?.stalledDirTtlMs ?? DEFAULT_STALLED_DIR_TTL_MS,
    maxConcurrentProbes: options?.maxConcurrentProbes ?? DEFAULT_MAX_CONCURRENT_PROBES,
    budget: getActiveProbeBudget(),
    readNow,
    trackDirs: useCache || isDefaultProbe,
    expectedEpoch: epoch
  }
  const runLookup = async (): Promise<string | null> => {
    const outcome = await probeWindowsPathAsync(program, pathValue, env, cfg, options)
    // Trade-off: while an earlier PATH directory is stalled, a later PATH entry's binary wins and
    // stays cached for POSITIVE_CACHE_TTL_MS (5 s) even if the stalled directory recovers sooner.
    // Never negative-cache an all-missing outcome that experienced a timeout.
    if (useCache && (outcome.resolved !== null || !outcome.hadTimeout)) {
      setExecutableCacheEntry(cacheKey, outcome.resolved, readNow(), epoch)
    }
    return outcome.resolved
  }
  const flight = runLookup().finally(() => {
    if (useCache && inFlightLookups.get(cacheKey) === flight) {
      inFlightLookups.delete(cacheKey)
    }
  })
  if (useCache) {
    inFlightLookups.set(cacheKey, flight)
  }
  return withCallerSignal(flight, options?.signal)
}

export async function resolveWindowsPathExecutableAsync(
  program: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  isFileAsync?: (filePath: string) => Promise<boolean>,
  options?: ResolveWindowsPathExecutableAsyncOptions
): Promise<string> {
  const resolved = await resolveWindowsPathExecutableIfPresentAsync(
    program,
    env,
    platform,
    isFileAsync,
    options
  )
  // Absent from PATH/System32: return a non-bare path so libuv fails with ENOENT instead of searching cwd.
  return resolved ?? windowsSystem32Binary(program, env)
}
