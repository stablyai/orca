import os from 'node:os'
import {
  beginContainerCpuSample,
  finishContainerCpuSample,
  type ContainerCpuDeps,
  type ContainerCpuProbe,
  type ContainerCpuSample
} from './container-cpu-usage'

const CPU_SAMPLE_MS = 100
/** Longest one half of the container probe may take: a stalled procfs/cgroup read never settles. */
const CONTAINER_PROBE_DEADLINE_MS = 1_000
/** Begin gave up before proving anything: finish reports `unavailable` without touching the fs. */
const UNPROVEN_PROBE: ContainerCpuProbe = {
  scope: { kind: 'unknown' },
  before: null,
  startedAtNs: 0n
}
const CPU_TIMES = ['user', 'nice', 'sys', 'irq', 'idle'] as const

export type DiagnosticsCpuUsage = {
  /** Host-wide busy time from `os.cpus()` over the window; null when unmeasurable. */
  hostCpuUsagePercent: number | null
  /** Absent outside a Linux container, so container fields stay omitted there. */
  container?: ContainerCpuSample
}

// Use a fresh interval even after hours without diagnostics requests; abort clears the timer.
function waitForSampleWindow(signal?: AbortSignal): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  if (signal?.aborted) {
    resolve()
    return promise
  }
  const onAbort = (): void => {
    clearTimeout(timer)
    resolve()
  }
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort)
    resolve()
  }, CPU_SAMPLE_MS)
  signal?.addEventListener('abort', onAbort, { once: true })
  return promise
}

/**
 * Runs one half of the container probe under its own deadline, independent of the caller's
 * signal. Expiry aborts the half's reads; the timer is cleared as soon as the half settles.
 */
async function withProbeDeadline<T>(
  signal: AbortSignal | undefined,
  run: (probeSignal: AbortSignal) => Promise<T>
): Promise<{ value: T; expired: boolean }> {
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), CONTAINER_PROBE_DEADLINE_MS)
  try {
    const value = await run(signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal)
    return { value, expired: deadline.signal.aborted }
  } finally {
    clearTimeout(timer)
  }
}

export async function sampleHostCpuUsage(signal?: AbortSignal): Promise<number | null> {
  if (signal?.aborted) {
    return null
  }
  try {
    const before = os.cpus()
    if (before.length === 0) {
      return null
    }
    await waitForSampleWindow(signal)
    if (signal?.aborted) {
      return null
    }
    return computeHostCpuUsagePercent(before, os.cpus())
  } catch {
    return null
  }
}

/**
 * Host (`os.cpus()`) and container (guest-root cgroup) readings over one shared 100ms window.
 * Every failure is contained: unmeasurable host or container yields null, never a thrown error.
 * It always settles without the caller's help: each container half has its own deadline, and a
 * half that misses it reports the container as `unavailable` while host CPU is still returned.
 */
export async function sampleDiagnosticsCpuUsage(
  signal?: AbortSignal,
  containerDeps: ContainerCpuDeps = {}
): Promise<DiagnosticsCpuUsage> {
  if (signal?.aborted) {
    return { hostCpuUsagePercent: null }
  }
  let before: os.CpuInfo[] | null = null
  try {
    const cpus = os.cpus()
    before = cpus.length === 0 ? null : cpus
  } catch {
    before = null
  }
  // The signal reaches the probe so an abort or a missed deadline stops its remaining cgroup reads.
  let probe: ContainerCpuProbe | undefined
  if (signal?.aborted) {
    probe = undefined
  } else {
    try {
      const begun = await withProbeDeadline(signal, (probeSignal) =>
        beginContainerCpuSample({ ...containerDeps, signal: probeSignal })
      )
      // An expired begin never learned whether this is a container: fail closed, do not omit.
      probe = begun.expired && !signal?.aborted ? UNPROVEN_PROBE : begun.value
    } catch {
      probe = undefined
    }
  }
  await waitForSampleWindow(signal)
  if (signal?.aborted) {
    return { hostCpuUsagePercent: null }
  }
  let hostCpuUsagePercent: number | null = null
  if (before) {
    try {
      hostCpuUsagePercent = computeHostCpuUsagePercent(before, os.cpus())
    } catch {
      hostCpuUsagePercent = null
    }
  }
  if (!probe || signal?.aborted) {
    return { hostCpuUsagePercent }
  }
  try {
    const sampledProbe = probe
    // A finish that misses its deadline sees aborted reads and returns `unavailable` itself.
    const { value: container } = await withProbeDeadline(signal, (probeSignal) =>
      finishContainerCpuSample(sampledProbe, { ...containerDeps, signal: probeSignal })
    )
    // A cancellation that lands while finish() is awaiting must not return a container reading,
    // and host CPU is dropped with it so a cancelled sample never mixes fresh and stale values.
    if (signal?.aborted) {
      return { hostCpuUsagePercent: null }
    }
    return { hostCpuUsagePercent, container }
  } catch {
    return signal?.aborted ? { hostCpuUsagePercent: null } : { hostCpuUsagePercent }
  }
}

export function computeHostCpuUsagePercent(
  before: readonly os.CpuInfo[],
  after: readonly os.CpuInfo[],
  platform: NodeJS.Platform = process.platform
): number | null {
  if (before.length !== after.length) {
    return null
  }

  // On Windows, libuv already includes interrupt time in sys.
  const includeIrq = platform !== 'win32'
  let busy = 0
  let idle = 0
  for (let i = 0; i < before.length; i++) {
    for (const key of CPU_TIMES) {
      if (key === 'irq' && !includeIrq) {
        continue
      }
      const start = before[i].times[key]
      const end = after[i].times[key]
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
        return null
      }
      if (key === 'idle') {
        idle += end - start
      } else {
        busy += end - start
      }
    }
  }
  const total = busy + idle
  if (!Number.isSafeInteger(total) || total <= 0) {
    return null
  }
  const percent = (busy / total) * 100
  return Math.round(Math.min(100, Math.max(0, percent)) * 10) / 10
}
