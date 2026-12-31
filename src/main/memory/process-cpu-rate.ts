import os from 'node:os'

/** Readings closer together than this are too noisy to difference. */
export const CPU_MIN_SAMPLE_MS = 250
/** A longer gap (sleep, a closed dashboard) would average over the pause. */
export const CPU_STALE_AFTER_MS = 10_000

export type ProcessCpuTimes = {
  cpuTicks: bigint
  startTimeId: string
}

// os.cpus() reads /proc synchronously on Linux, so the count is taken once.
let maxProcessCpu: number | undefined

/** Sets each row's percent of one core from two readings of the process's own CPU time. */
export function applyProcessCpuRates(
  rows: readonly { pid: number; cpu: number }[],
  current: ReadonlyMap<number, ProcessCpuTimes>,
  previous: ReadonlyMap<number, ProcessCpuTimes>,
  elapsedMs: number,
  ticksPerMs: number,
  /** True for a process started after the previous reading, so all its CPU time is new. */
  startedSince: (times: ProcessCpuTimes) => boolean = () => false
): void {
  maxProcessCpu ??= Math.max(1, os.cpus().length) * 100
  for (const row of rows) {
    const now = current.get(row.pid)
    if (!now) {
      continue
    }
    const before = previous.get(row.pid)
    // A reused PID must not inherit another process's baseline.
    const baseTicks =
      before?.startTimeId === now.startTimeId ? before.cpuTicks : startedSince(now) ? 0n : undefined
    // A counter that went backwards was reset.
    if (baseTicks === undefined || now.cpuTicks < baseTicks) {
      continue
    }
    const cpuMs = Number(now.cpuTicks - baseTicks) / ticksPerMs
    row.cpu = Math.min(maxProcessCpu, Math.max(0, (cpuMs / elapsedMs) * 100))
  }
}
