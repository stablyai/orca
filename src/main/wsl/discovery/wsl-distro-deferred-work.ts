import { listRunningWslDistrosAsync } from './distro-catalog'
import { outsideWslUserAct } from './wsl-user-act-scope'
import { onConfirmedRunningWslDistros } from './wsl-running-distro-cache'
import { confirmedWslRunningFloor, wslStopWindowKey as distroKey } from './wsl-distro-stop-window'
import { errorMessage } from '#shared/errors/error-message'

// Background work waiting on a distro to run; re-exported by the background distro gate.

type DeferredTask = () => unknown

const deferredTasksByDistro = new Map<string, Map<string, DeferredTask>>()
let unsubscribeObservations: (() => void) | null = null

/** In-memory deferred work is keyed per distro; callers must rediscover it after restart. Returns a cancel. */
export function deferUntilWslDistroRunning(
  distro: string,
  key: string,
  task: DeferredTask
): () => void {
  const keyForDistro = distroKey(distro)
  if (!keyForDistro) {
    return () => {}
  }
  // A probe started inside a user act must not hand its boot allowance to the drain it causes.
  // A list probed while a distro was still stopping names it too: only a settled one may drain it.
  unsubscribeObservations ??= onConfirmedRunningWslDistros((distros, probeStartedAt) => {
    const settled = distros.filter((distro) => probeStartedAt >= confirmedWslRunningFloor(distro))
    for (const distro of distros) {
      if (!settled.includes(distro)) {
        probeAfterStopSettles(distro)
      }
    }
    outsideWslUserAct(() => noteWslDistrosRunning(settled))
  })
  let tasks = deferredTasksByDistro.get(keyForDistro)
  if (!tasks) {
    tasks = new Map()
    deferredTasksByDistro.set(keyForDistro, tasks)
  }
  tasks.set(key, task)
  return () => {
    const current = deferredTasksByDistro.get(keyForDistro)
    if (current?.get(key) === task) {
      current.delete(key)
    }
  }
}

export function hasDeferredWslWork(distro?: string): boolean {
  return distro === undefined
    ? [...deferredTasksByDistro.values()].some((tasks) => tasks.size > 0)
    : Boolean(deferredTasksByDistro.get(distroKey(distro))?.size)
}

/** Whether any distro has deferred work under one of these key prefixes; spawns nothing. */
export function hasWslDistroWorkDeferred(keyPrefixes: readonly string[]): boolean {
  return [...deferredTasksByDistro.values()].some((tasks) =>
    [...tasks.keys()].some((key) => keyPrefixes.some((prefix) => key.startsWith(prefix)))
  )
}

const settleProbes = new Map<string, ReturnType<typeof setTimeout>>()

/** Deferred work a list inside a stop's confirm window skipped should not wait on an unrelated probe: list once more past the settle. */
function probeAfterStopSettles(distro: string): void {
  const key = distroKey(distro)
  if (!deferredTasksByDistro.get(key)?.size || settleProbes.has(key)) {
    return
  }
  const floor = confirmedWslRunningFloor(distro)
  const timer = setTimeout(
    () => {
      settleProbes.delete(key)
      void listRunningWslDistrosAsync({ requireConfirmed: true, startedAfter: floor }).catch(
        () => {}
      )
    },
    Math.max(Math.ceil(floor - performance.now()), 0) + 1
  )
  timer.unref?.()
  settleProbes.set(key, timer)
}

/** Runs work deferred for these distros; callers must know they are running now. */
export function noteWslDistrosRunning(distros: readonly string[]): void {
  for (const distro of distros) {
    const keyForDistro = distroKey(distro)
    const tasks = deferredTasksByDistro.get(keyForDistro)
    if (!tasks) {
      continue
    }
    deferredTasksByDistro.delete(keyForDistro)
    for (const task of tasks.values()) {
      try {
        // A drain inside a user act must not hand its boot allowance to deferred work.
        void Promise.resolve(outsideWslUserAct(task)).catch(logDeferredTaskFailure)
      } catch (error) {
        logDeferredTaskFailure(error)
      }
    }
  }
}

function logDeferredTaskFailure(error: unknown): void {
  console.warn('[wsl] deferred background work failed:', errorMessage(error))
}
