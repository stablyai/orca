import { win32 } from 'node:path'
import { CACHE_LIMIT, getCacheEpoch } from './windows-path-executable'
import {
  acquireProbeSlot,
  cancelProbeBudgetWaiters,
  createProbeBudget,
  disposeProbeWorkers,
  releaseProbeSlot,
  type IsolatedProbeHandle,
  type ProbeBudget
} from './windows-path-probe-worker'

export const TIMED_OUT = 'timed_out'

type DirectoryProbeState = { tail: Promise<void>; activeTimedOut: boolean }

export type DirProbeConfig = {
  probeFile: (filePath: string) => IsolatedProbeHandle
  timeoutMs: number
  stalledDirTtlMs: number
  maxConcurrentProbes: number
  budget: ProbeBudget
  readNow: () => number
  trackDirs: boolean
  expectedEpoch: number
}

const dirProbeStates = new Map<string, DirectoryProbeState>()
const stalledDirs = new Map<string, number>()
let probeBudget: ProbeBudget = createProbeBudget()

export function getActiveProbeBudget(): ProbeBudget {
  return probeBudget
}

export function clearStalledDirProbeState(): void {
  dirProbeStates.clear()
  stalledDirs.clear()
  cancelProbeBudgetWaiters(probeBudget)
  probeBudget = createProbeBudget()
  disposeProbeWorkers()
}

export function normalizeWindowsDirKey(dir: string): string {
  const normalized = win32.normalize(dir.trim())
  const { root } = win32.parse(normalized)
  const trimmed = normalized.length > root.length ? normalized.replace(/[\\/]+$/, '') : normalized
  return trimmed.toLowerCase()
}

export function isDirStalled(dirKey: string, now: number): boolean {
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

// Serialize probes per directory and bound global outstanding probes (retaining each slot until
// the underlying probe settles, never releasing on timeout) while isolating default stats off libuv.
export function probeInDirectoryWithTimeout(
  dirKey: string,
  candidate: string,
  cfg: DirProbeConfig
): Promise<boolean | typeof TIMED_OUT> {
  if (!cfg.trackDirs) {
    const probe = cfg.probeFile(candidate)
    return withProbeTimeout(probe.promise, cfg.timeoutMs).then((result) => {
      if (result === TIMED_OUT) {
        probe.markTimedOut()
      }
      return result
    })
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
  let callerTimedOut = false
  let probeStarted = false
  let cancelSlotWait: (() => void) | undefined
  let markWorkerTimedOut: (() => void) | undefined

  const run = activeState.tail.then(async (): Promise<boolean | typeof TIMED_OUT> => {
    if (callerTimedOut || activeState.activeTimedOut || isDirStalled(dirKey, cfg.readNow())) {
      return TIMED_OUT
    }
    const slot = acquireProbeSlot(cfg.budget, cfg.maxConcurrentProbes)
    cancelSlotWait = slot.cancel
    const acquired = await slot.promise
    cancelSlotWait = undefined
    if (
      !acquired ||
      callerTimedOut ||
      activeState.activeTimedOut ||
      isDirStalled(dirKey, cfg.readNow())
    ) {
      if (acquired) {
        releaseProbeSlot(cfg.budget, cfg.maxConcurrentProbes)
      }
      return TIMED_OUT
    }
    probeStarted = true
    try {
      const probe = cfg.probeFile(candidate)
      markWorkerTimedOut = probe.markTimedOut
      if (callerTimedOut) {
        probe.markTimedOut()
      }
      return await probe.promise
    } finally {
      releaseProbeSlot(cfg.budget, cfg.maxConcurrentProbes)
    }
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
      callerTimedOut = true
      cancelSlotWait?.()
      markWorkerTimedOut?.()
      if (probeStarted) {
        // Keep the directory marked stalled until this underlying probe settles AND cooldown expires.
        activeState.activeTimedOut = true
        markDirStalled(dirKey, cfg.readNow(), cfg.stalledDirTtlMs, cfg.expectedEpoch)
      }
    }
    return result
  })
}
