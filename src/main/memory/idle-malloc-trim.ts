import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { loadPatchedNodePtyAddon } from '../pty/process-retirement/native-process-exit-watch'

const WATCH_MS = 60_000
const REST_MIN_MS = 2 * 60_000
const REST_MAX_MS = 15 * 60_000
/** Main loop only: background indexing can keep workers busy for an hour with nobody waiting. */
const QUIET_LOOP_UTILIZATION = 0.1
const QUIET_WINDOWS = 2
const WORK_CPU_MS = 30_000
/** The trim runs on another thread; read what it left once it is done. */
const TRIM_SETTLE_MS = 5_000

type IdleTrimWindow = { ms: number; loopUtilization: number; cpuMs: number; rss: number }

type IdleTrimOptions = {
  /** Also owe a trim once resident memory is this far above its lowest level since the last one. */
  growthBytes?: number
  /** Milliseconds until a stall meets nobody. Trims that only growth asks for wait for the longer pause. */
  untilPause?: (options: { fromPolls: boolean }) => number
}

/** `rest`: nothing worth returning yet. `watch`: memory is owed, but the loop is not yet quiet. */
export type IdleTrimStep = 'rest' | 'watch' | 'trim-after-work' | 'trim-after-growth'

export function createIdleTrimPolicy({ growthBytes = Infinity }: IdleTrimOptions = {}): {
  next: (window: IdleTrimWindow) => IdleTrimStep
  trimmed: () => void
  settled: (rss: number) => void
} {
  // Startup counts as work: compiling the bundle frees tens of megabytes.
  let workMs = WORK_CPU_MS
  let quietWindows = 0
  let lowestRss = Infinity
  return {
    next: ({ ms, loopUtilization, cpuMs, rss }) => {
      workMs += cpuMs
      lowestRss = Math.min(lowestRss, rss)
      // A longer window can average away a busy last minute.
      const quiet = ms <= WATCH_MS && loopUtilization <= QUIET_LOOP_UTILIZATION
      quietWindows = quiet ? quietWindows + 1 : 0
      const worked = workMs >= WORK_CPU_MS
      if (!worked && rss - lowestRss < growthBytes) {
        return 'rest'
      }
      if (quietWindows < QUIET_WINDOWS) {
        return 'watch'
      }
      return worked ? 'trim-after-work' : 'trim-after-growth'
    },
    trimmed: () => {
      workMs = 0
      // Memory still in use after a trim must not make the next one due.
      lowestRss = Infinity
    },
    settled: (rss) => {
      lowestRss = Math.min(lowestRss, rss)
    }
  }
}

/**
 * glibc keeps what V8 and ended workers free in its arenas. Return it while idle, so steady requests
 * never pay for it. Electron and Bun bring their own allocators.
 */
export function startIdleMallocTrim(options: IdleTrimOptions = {}): void {
  if (process.platform !== 'linux' || process.versions.electron || process.versions.bun) {
    return
  }
  const policy = createIdleTrimPolicy(options)
  const untilPause = options.untilPause ?? (() => 0)
  let restMs = REST_MIN_MS
  const rest = (): void => {
    arm(restMs)
    restMs = Math.min(restMs * 2, REST_MAX_MS)
  }
  const trim = (): void => {
    if (!trimMalloc()) {
      return
    }
    policy.trimmed()
    setTimeout(() => policy.settled(process.memoryUsage.rss()), TRIM_SETTLE_MS).unref()
    restMs = REST_MIN_MS
    rest()
  }
  const arm = (ms: number): (() => boolean) => {
    const loop = performance.eventLoopUtilization()
    const cpu = process.cpuUsage()
    let ended = false
    const timer = setTimeout(async () => {
      ended = true
      const { user, system } = process.cpuUsage(cpu)
      const { utilization } = performance.eventLoopUtilization(loop)
      const step = policy.next({
        ms,
        loopUtilization: utilization,
        cpuMs: (user + system) / 1000,
        rss: process.memoryUsage.rss()
      })
      if (step === 'watch') {
        arm(WATCH_MS)
      } else if (step === 'rest' || (await isSwapped())) {
        rest()
      } else {
        trimInPause({ fromPolls: step === 'trim-after-growth' })
      }
    }, ms).unref()
    return () => {
      const { utilization } = performance.eventLoopUtilization(loop)
      if (ended || utilization > QUIET_LOOP_UTILIZATION) {
        return false
      }
      ended = true
      clearTimeout(timer)
      return true
    }
  }
  /** Looks for the pause during one more window, which then decides anew whether to trim at all. */
  const trimInPause = (kind: { fromPolls: boolean }): void => {
    if (untilPause(kind) === 0) {
      trim()
      return
    }
    const endWindow = arm(WATCH_MS)
    const until = performance.now() + WATCH_MS
    const look = (): void => {
      const waitMs = untilPause(kind)
      if (performance.now() + waitMs >= until) {
        return
      }
      setTimeout(async () => {
        if (await isSwapped()) {
          return
        }
        if (untilPause(kind) > 0) {
          look()
        } else if (endWindow()) {
          trim()
        }
      }, waitMs).unref()
    }
    look()
  }
  arm(WATCH_MS)
}

/** Trimming reads swapped-out free chunks back in with malloc locked: a stall on a slow disk. */
async function isSwapped(): Promise<boolean> {
  const status = await readFile('/proc/self/status', 'utf8').catch(() => '')
  return !/^VmSwap:\s+0 kB$/m.test(status)
}

/** False when this host's addon has no trim: musl, or built before it was added. */
function trimMalloc(): boolean {
  try {
    const native = loadPatchedNodePtyAddon()
    if (
      typeof native === 'object' &&
      native !== null &&
      'trimMalloc' in native &&
      typeof native.trimMalloc === 'function'
    ) {
      native.trimMalloc()
      return true
    }
  } catch {
    // Optional: without the addon the memory simply stays held.
  }
  return false
}
