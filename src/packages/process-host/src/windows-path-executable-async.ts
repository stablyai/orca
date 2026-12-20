import { lstat, stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import {
  CACHE_LIMIT,
  absoluteWindowsPathEntries,
  candidateExtension,
  candidateNames,
  getCacheEpoch,
  getExecutableCacheEntry,
  isBareWindowsExecutable,
  resolveWindowsPathEnv,
  setExecutableCacheEntry
} from './windows-path-executable'
import { windowsSystem32Binary } from './windows-system-binary'

const DEFAULT_PROBE_TIMEOUT_MS = 2_000
const DEFAULT_SLOW_PROBE_LOG_THRESHOLD_MS = 500
const DEFAULT_STALLED_DIR_TTL_MS = 60_000
const TIMED_OUT = 'timed_out'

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
  slowProbeLogThresholdMs?: number
  onSlowProbe?: (event: WindowsPathSlowProbeEvent) => void
  signal?: AbortSignal
}

type DirectoryProbeState = { tail: Promise<void>; activeTimedOut: boolean }
type ProbeOutcome = { resolved: string | null; hadTimeout: boolean }

const inFlightLookups = new Map<string, Promise<string | null>>()
const dirProbeStates = new Map<string, DirectoryProbeState>()
const stalledDirs = new Map<string, number>()

export function clearAsyncExecutableResolutionState(): void {
  inFlightLookups.clear()
  dirProbeStates.clear()
  stalledDirs.clear()
}

function normalizeWindowsDirKey(dir: string): string {
  return dir
    .trim()
    .replace(/[\\/]+$/, '')
    .toLowerCase()
}

function isDirStalled(dirKey: string, now: number): boolean {
  if (dirProbeStates.get(dirKey)?.activeTimedOut) {
    return true
  }
  const until = stalledDirs.get(dirKey)
  if (until === undefined) {
    return false
  }
  if (now < until) {
    return true
  }
  stalledDirs.delete(dirKey)
  return false
}

function markDirStalled(dirKey: string, now: number, ttlMs: number, expectedEpoch: number): void {
  if (expectedEpoch !== getCacheEpoch()) {
    return
  }
  if (stalledDirs.size >= CACHE_LIMIT) {
    for (const [key, until] of stalledDirs) {
      if (now >= until) {
        stalledDirs.delete(key)
      }
    }
    if (stalledDirs.size >= CACHE_LIMIT) {
      stalledDirs.clear()
    }
  }
  stalledDirs.set(dirKey, now + ttlMs)
}

async function defaultIsFileAsync(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false
    }
    // Store app aliases (WindowsApps\python.exe, winget.exe) are reparse points libuv launches but stat cannot follow.
    return lstat(filePath)
      .then((stats) => !stats.isDirectory())
      .catch(() => false)
  }
}

function defaultLogSlowProbe(event: WindowsPathSlowProbeEvent): void {
  console.warn(
    `[process-host] slow Windows PATH probe: program=${event.program} entryIndex=${event.pathEntryIndex} ext=${event.extension || 'exact'} durationMs=${Math.round(event.durationMs)} timedOut=${event.timedOut}`
  )
}

function guardIsFileAsync(
  isFileAsync: (filePath: string) => Promise<boolean>
): (filePath: string) => Promise<boolean> {
  return (filePath) =>
    Promise.resolve()
      .then(() => isFileAsync(filePath))
      .catch(() => false)
}

function withProbeTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs)
    timer.unref?.()
  })
  return Promise.race([promise, timedOut]).finally(() => clearTimeout(timer))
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

type DirProbeConfig = {
  isFileSafe: (filePath: string) => Promise<boolean>
  timeoutMs: number
  stalledDirTtlMs: number
  readNow: () => number
  trackDirs: boolean
  expectedEpoch: number
}

// Serialize probes per directory so a hung share occupies at most one libuv threadpool slot,
// and remember stalled directories so repeated TTL cycles skip them immediately.
function probeInDirectoryWithTimeout(
  dirKey: string,
  candidate: string,
  cfg: DirProbeConfig
): Promise<boolean | typeof TIMED_OUT> {
  if (!cfg.trackDirs) {
    return withProbeTimeout(cfg.isFileSafe(candidate), cfg.timeoutMs)
  }
  if (isDirStalled(dirKey, cfg.readNow())) {
    return Promise.resolve(TIMED_OUT)
  }
  let state = dirProbeStates.get(dirKey)
  if (!state) {
    state = { tail: Promise.resolve(), activeTimedOut: false }
    dirProbeStates.set(dirKey, state)
  }
  const activeState = state
  // Start the next stat only after the directory's prior stat settles and if it did not stall.
  const run = activeState.tail.then((): Promise<boolean | typeof TIMED_OUT> | typeof TIMED_OUT => {
    if (activeState.activeTimedOut || isDirStalled(dirKey, cfg.readNow())) {
      return TIMED_OUT
    }
    return cfg.isFileSafe(candidate)
  })
  const nextTail = run.then(
    () => undefined,
    () => undefined
  )
  activeState.tail = nextTail
  void nextTail.then(() => {
    if (activeState.tail === nextTail) {
      activeState.activeTimedOut = false
      if (dirProbeStates.get(dirKey) === activeState) {
        dirProbeStates.delete(dirKey)
      }
    }
  })
  return withProbeTimeout(run, cfg.timeoutMs).then((result) => {
    if (result === TIMED_OUT) {
      // Keep the directory marked stalled until this libuv request settles AND the cooldown expires.
      activeState.activeTimedOut = true
      markDirStalled(dirKey, cfg.readNow(), cfg.stalledDirTtlMs, cfg.expectedEpoch)
    }
    return result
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
  isFileAsync: (filePath: string) => Promise<boolean> = defaultIsFileAsync,
  options?: ResolveWindowsPathExecutableAsyncOptions
): Promise<string | null> {
  if (platform !== 'win32' || !isBareWindowsExecutable(program)) {
    return program
  }
  if (options?.signal?.aborted) {
    throw abortError()
  }
  const useCache = options?.cache ?? isFileAsync === defaultIsFileAsync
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
    isFileSafe: guardIsFileAsync(isFileAsync),
    timeoutMs: options?.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
    stalledDirTtlMs: options?.stalledDirTtlMs ?? DEFAULT_STALLED_DIR_TTL_MS,
    readNow,
    trackDirs: useCache || isFileAsync === defaultIsFileAsync,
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
  isFileAsync: (filePath: string) => Promise<boolean> = defaultIsFileAsync,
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
