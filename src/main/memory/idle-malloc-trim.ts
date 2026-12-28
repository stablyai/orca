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

type IdleTrimWindow = { ms: number; loopUtilization: number; cpuMs: number }

/** `rest`: nothing worth returning yet. `watch`: memory is owed, but the loop is not yet quiet. */
export type IdleTrimStep = 'rest' | 'watch' | 'trim'

export function createIdleTrimPolicy(): {
  next: (window: IdleTrimWindow) => IdleTrimStep
  trimmed: () => void
} {
  // Startup counts as work: compiling the bundle frees tens of megabytes.
  let workMs = WORK_CPU_MS
  let quietWindows = 0
  return {
    next: ({ ms, loopUtilization, cpuMs }) => {
      workMs += cpuMs
      // A longer window can average away a busy last minute.
      const quiet = ms <= WATCH_MS && loopUtilization <= QUIET_LOOP_UTILIZATION
      quietWindows = quiet ? quietWindows + 1 : 0
      if (workMs < WORK_CPU_MS) {
        return 'rest'
      }
      return quietWindows < QUIET_WINDOWS ? 'watch' : 'trim'
    },
    trimmed: () => {
      workMs = 0
    }
  }
}

/** Electron and Bun bring their own allocators. */
function usesSystemMalloc(): boolean {
  return process.platform === 'linux' && !process.versions.electron && !process.versions.bun
}

/** Compiling the server bundle leaves up to ~180 MB free in glibc. Call it before clients can connect. */
export function trimMallocDuringStartup(): void {
  if (usesSystemMalloc()) {
    void isSwapped().then((swapped) => swapped || trimMalloc())
  }
}

/**
 * glibc keeps what V8 and ended workers free in its arenas. Return it while idle, so steady requests
 * never pay for it.
 */
export function startIdleMallocTrim(): void {
  if (!usesSystemMalloc()) {
    return
  }
  const policy = createIdleTrimPolicy()
  let restMs = REST_MIN_MS
  const arm = (ms: number): void => {
    const loop = performance.eventLoopUtilization()
    const cpu = process.cpuUsage()
    setTimeout(async () => {
      const { user, system } = process.cpuUsage(cpu)
      const { utilization } = performance.eventLoopUtilization(loop)
      const step = policy.next({ ms, loopUtilization: utilization, cpuMs: (user + system) / 1000 })
      if (step === 'watch') {
        arm(WATCH_MS)
        return
      }
      if (step === 'trim' && !(await isSwapped())) {
        if (!trimMalloc()) {
          return
        }
        policy.trimmed()
        restMs = REST_MIN_MS
      }
      arm(restMs)
      restMs = Math.min(restMs * 2, REST_MAX_MS)
    }, ms).unref()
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
