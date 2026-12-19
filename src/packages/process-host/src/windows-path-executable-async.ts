import { lstat, stat } from 'node:fs/promises'
import { win32 } from 'node:path'
import {
  absoluteWindowsPathEntries,
  candidateExtension,
  candidateNames,
  deleteExecutableCacheEntry,
  getCacheEpoch,
  getExecutableCacheEntry,
  inFlightLookups,
  isBareWindowsExecutable,
  resolveWindowsPathEnv,
  setExecutableCacheEntry
} from './windows-path-executable-cache'
import { windowsSystem32Binary } from './windows-system-binary'

const DEFAULT_PROBE_TIMEOUT_MS = 2_000
const DEFAULT_SLOW_PROBE_LOG_THRESHOLD_MS = 500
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
  slowProbeLogThresholdMs?: number
  onSlowProbe?: (event: WindowsPathSlowProbeEvent) => void
  signal?: AbortSignal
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

// A throwing or rejecting probe must never fail resolution: absent is a negative answer.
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

type ProbeOutcome = { resolved: string | null; hadTimeout: boolean }

async function probeWindowsPathAsync(
  program: string,
  pathValue: string,
  env: NodeJS.ProcessEnv,
  isFileAsync: (filePath: string) => Promise<boolean>,
  options?: ResolveWindowsPathExecutableAsyncOptions
): Promise<ProbeOutcome> {
  const names = candidateNames(program)
  const probeTimeoutMs = options?.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  const slowProbeLogThresholdMs =
    options?.slowProbeLogThresholdMs ?? DEFAULT_SLOW_PROBE_LOG_THRESHOLD_MS
  const onSlowProbe = options?.onSlowProbe ?? defaultLogSlowProbe
  const isFileSafe = guardIsFileAsync(isFileAsync)
  let hadTimeout = false
  // Entry index -1 is System32, probed after every trusted absolute PATH entry.
  const groups: [number, string][] = [...absoluteWindowsPathEntries(pathValue).entries(), [-1, '']]
  for (const [index, entry] of groups) {
    for (const name of names) {
      const candidate = index === -1 ? windowsSystem32Binary(name, env) : win32.join(entry, name)
      // Probe duration is real time: a fake clock may be constant across probes.
      const startedAt = Date.now()
      const result = await withProbeTimeout(isFileSafe(candidate), probeTimeoutMs)
      const durationMs = Date.now() - startedAt
      if (result === TIMED_OUT || durationMs >= slowProbeLogThresholdMs) {
        onSlowProbe({
          program,
          pathEntryIndex: index,
          extension: candidateExtension(candidate),
          durationMs,
          timedOut: result === TIMED_OUT
        })
      }
      if (result === TIMED_OUT) {
        // Skip the rest of this directory (and never negative-cache below) and trust the next entry.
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
  const isFileSafe = guardIsFileAsync(isFileAsync)
  const { pathValue, systemRoot } = resolveWindowsPathEnv(env)
  const cacheKey = useCache ? `${program}\0${pathValue}\0${systemRoot}` : ''
  const epoch = getCacheEpoch()
  const now = useCache ? readNow() : 0

  if (useCache) {
    const cached = getExecutableCacheEntry(cacheKey)
    if (cached !== undefined) {
      if (now < cached.expiresAt && cached.resolved !== null) {
        const revalidated = await withCallerSignal(
          withProbeTimeout(
            isFileSafe(cached.resolved),
            options?.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
          ),
          options?.signal
        )
        // A timed-out revalidation must re-probe rather than trust a hit it never confirmed.
        if (revalidated === true) {
          return cached.resolved
        }
      } else if (now < cached.expiresAt) {
        return null
      }
      deleteExecutableCacheEntry(cacheKey)
    }
    const inFlight = inFlightLookups.get(cacheKey)
    if (inFlight !== undefined) {
      return withCallerSignal(inFlight, options?.signal)
    }
  }

  const flight = probeWindowsPathAsync(program, pathValue, env, isFileSafe, options)
    .then((outcome) => {
      // Bound positive entries (even past a skipped stalled dir) and skip negative caching after a timeout.
      if (useCache && (outcome.resolved !== null || !outcome.hadTimeout)) {
        setExecutableCacheEntry(cacheKey, outcome.resolved, readNow(), epoch)
      }
      return outcome.resolved
    })
    .finally(() => {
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
