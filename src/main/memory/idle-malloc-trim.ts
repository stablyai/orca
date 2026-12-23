import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { loadPatchedNodePtyAddon } from '../pty/process-retirement/native-process-exit-watch'

const WATCH_MS = 60_000
const REST_MAX_MS = 15 * 60_000
/** Main loop only: background indexing can keep workers busy for an hour with nobody waiting. */
const QUIET_LOOP_UTILIZATION = 0.1
const QUIET_WINDOWS = 2
const WORK_CPU_MS = 30_000

/** `rest`: nothing worth returning yet. `watch`: memory is owed, but the loop was busy. */
export type IdleTrimStep = 'rest' | 'watch' | 'trim'

export function createIdleTrimPolicy(): (loopUtilization: number, cpuMs: number) => IdleTrimStep {
  // Startup counts as work: compiling the bundle frees tens of megabytes.
  let workMs = WORK_CPU_MS
  let quietWindows = 0
  return (loopUtilization, cpuMs) => {
    workMs += cpuMs
    if (workMs < WORK_CPU_MS) {
      quietWindows = 0
      return 'rest'
    }
    quietWindows = loopUtilization <= QUIET_LOOP_UTILIZATION ? quietWindows + 1 : 0
    if (quietWindows < QUIET_WINDOWS) {
      return 'watch'
    }
    workMs = 0
    quietWindows = 0
    return 'trim'
  }
}

/**
 * glibc keeps what V8 and ended workers free in its arenas. Return it while idle, so steady requests
 * never pay for it. Electron and Bun bring their own allocators.
 */
export function startIdleMallocTrim(): void {
  if (process.platform !== 'linux' || process.versions.electron || process.versions.bun) {
    return
  }
  const nextStep = createIdleTrimPolicy()
  const arm = (delayMs: number): void => {
    const loop = performance.eventLoopUtilization()
    const cpu = process.cpuUsage()
    setTimeout(async () => {
      const { user, system } = process.cpuUsage(cpu)
      const { utilization } = performance.eventLoopUtilization(loop)
      const step = nextStep(utilization, (user + system) / 1000)
      if (step === 'trim' && !(await isSwapped()) && !trimMalloc()) {
        return
      }
      arm(step === 'watch' ? WATCH_MS : Math.min(delayMs * 2, REST_MAX_MS))
    }, delayMs).unref()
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
