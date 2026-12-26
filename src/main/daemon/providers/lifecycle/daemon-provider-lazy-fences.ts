import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { hasLiveOrUnprovenDaemonInDir } from '../../endpoint/publication/daemon-live-endpoint-scan'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import type { DaemonSpawner } from '../../launch/daemon-spawner'

export const DEFERRED_EMPTY_PROOF_TIMEOUT_MS = 3_000

const activeStartupSpawners = new Set<DaemonSpawner>()
const abandonedSpawners = new Set<DaemonSpawner>()
let fullShutdownSeq = 0
let admissionFenceCount = 0
let admissionFenceWaiters: (() => void)[] = []

export function getFullDaemonShutdownSeq(): number {
  return fullShutdownSeq
}

/** Tracks an in-flight spawner (eager or lazy) before ensureRunning() so shutdownDaemon() trips its shutdown latch. */
export function registerActiveStartupSpawner(spawner: DaemonSpawner): () => void {
  activeStartupSpawners.add(spawner)
  return () => {
    activeStartupSpawners.delete(spawner)
  }
}

/** Retains a daemon spawner from a timed-out/disconnected late startup so full shutdown can still kill it. */
export function rememberAbandonedDaemonSpawner(spawner: DaemonSpawner): void {
  const handle = spawner.getHandle()
  if (handle && !handle.adopted && !handle.inheritedSessions) {
    abandonedSpawners.add(spawner)
  }
}

export function clearAbandonedDaemonSpawners(): void {
  abandonedSpawners.clear()
}

/**
 * Synchronously increments fullShutdownSeq and starts shutdown on every active/abandoned spawner so
 * even a slow launcher that outlasts teardown wait will shut down its launched handle on completion.
 */
export function beginFullDaemonSpawnersShutdown(): Promise<void> {
  fullShutdownSeq += 1
  const toShutdown = new Set<DaemonSpawner>([...activeStartupSpawners, ...abandonedSpawners])
  abandonedSpawners.clear()
  if (toShutdown.size === 0) {
    return Promise.resolve()
  }
  return Promise.allSettled(
    [...toShutdown].map((spawner) => spawner.shutdown({ ownedOnly: true }))
  ).then(() => undefined)
}

export function isDeferredAdmissionFenced(): boolean {
  return admissionFenceCount > 0
}

export function wakeDeferredAdmissionWaiters(): void {
  for (const wake of admissionFenceWaiters.splice(0)) {
    wake()
  }
}

/** Waits for the admission fence to lift, bounded by `maxWaitMs` and immediately woken by teardown. */
export function waitForDeferredAdmissionFence(maxWaitMs: number): Promise<void> {
  if (admissionFenceCount === 0 || maxWaitMs <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    let settled = false
    const done = (): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      admissionFenceWaiters = admissionFenceWaiters.filter((waiter) => waiter !== done)
      resolve()
    }
    const timer = setTimeout(done, maxWaitMs)
    timer.unref?.()
    admissionFenceWaiters.push(done)
  })
}

export function acquireDeferredAdmissionFence(): () => void {
  admissionFenceCount += 1
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    admissionFenceCount = Math.max(0, admissionFenceCount - 1)
    if (admissionFenceCount === 0) {
      wakeDeferredAdmissionWaiters()
    }
  }
}

/**
 * Fences new deferred admissions, bounds endpoint verification, and runs `underFence`
 * before releasing the admission fence so callers take an atomic snapshot with zero TOCTOU.
 */
export async function runDeferredEmptyProof<T>(
  check: {
    hasInstalledProvider: () => boolean
    hasInProcessSessions: () => boolean
    isStableIdle: () => boolean
    getInFlight: () => Promise<void> | undefined
  },
  underFence: () => Promise<T>,
  timeoutMs = DEFERRED_EMPTY_PROOF_TIMEOUT_MS
): Promise<{ empty: true; value: T } | { empty: false }> {
  const deadlineMs = performance.now() + timeoutMs
  const remainingMs = (): number => Math.max(0, deadlineMs - performance.now())
  if (check.hasInstalledProvider()) {
    return { empty: false }
  }
  const inFlight = check.getInFlight()
  if (inFlight) {
    const joined = await withTimeout(
      inFlight.then(
        () => true,
        () => true
      ),
      remainingMs(),
      false
    )
    if (!joined || check.hasInstalledProvider()) {
      return { empty: false }
    }
  }
  const release = acquireDeferredAdmissionFence()
  try {
    if (!check.isStableIdle() || check.hasInProcessSessions()) {
      return { empty: false }
    }
    const probeBudgetMs = remainingMs()
    if (probeBudgetMs <= 0) {
      return { empty: false }
    }
    const hasExternalDaemon = await withTimeout(
      hasLiveOrUnprovenDaemonInDir(getDaemonRuntimeDirPath()).catch(() => true),
      probeBudgetMs,
      true
    )
    if (hasExternalDaemon || !check.isStableIdle() || check.hasInProcessSessions()) {
      return { empty: false }
    }
    return { empty: true, value: await underFence() }
  } finally {
    release()
  }
}
