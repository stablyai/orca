import { loadPatchedNodePtyAddon } from '../pty/process-retirement/native-process-exit-watch'

const WINDOW_MS = 60_000
/** A server hosting open but quiet sessions still uses a few percent of a core. */
const QUIET_CPU_MS = WINDOW_MS / 10
const QUIET_WINDOWS = 2
const WORK_CPU_MS = 30_000

/** Takes the CPU time of each window; true once the process went quiet after real work. */
export function createIdleTrimPolicy(): (windowCpuMs: number) => boolean {
  // Startup counts as work: compiling the bundle frees tens of megabytes.
  let workMs = WORK_CPU_MS
  let quietWindows = 0
  return (windowCpuMs) => {
    workMs += windowCpuMs
    quietWindows = windowCpuMs <= QUIET_CPU_MS ? quietWindows + 1 : 0
    if (quietWindows < QUIET_WINDOWS || workMs < WORK_CPU_MS) {
      return false
    }
    workMs = 0
    return true
  }
}

/**
 * glibc keeps what V8 and ended workers free in its arenas. Return it while idle, so no request pays
 * for it. Electron and Bun bring their own allocators.
 */
export function startIdleMallocTrim(): void {
  if (process.platform !== 'linux' || process.versions.electron || process.versions.bun) {
    return
  }
  const shouldTrim = createIdleTrimPolicy()
  let last = process.cpuUsage()
  const timer = setInterval(() => {
    const { user, system } = process.cpuUsage(last)
    last = process.cpuUsage()
    if (shouldTrim((user + system) / 1000) && !trimMalloc()) {
      clearInterval(timer)
    }
  }, WINDOW_MS)
  timer.unref()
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
