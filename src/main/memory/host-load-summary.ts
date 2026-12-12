import os from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { collectHostMemory } from './host-memory'
import { cpuBusyRatio, type CpuCoreTimes } from '../../shared/diagnostics/cpu-busy-ratio'
import type { HostLoadSummary } from '../../shared/diagnostics/host-load-summary'

// Spans a dozen scheduler ticks on every platform while keeping one read well under a second.
const CPU_SAMPLE_MS = 200

/** This machine's load without a process sweep, so any paired client can ask for it often. */
export async function collectHostLoadSummary(
  countAgents: () => Promise<HostLoadSummary['agents']>
): Promise<HostLoadSummary> {
  const [cpu, memory, agents] = await Promise.all([
    sampleCpuBusyRatio(),
    collectHostMemory(),
    countAgents()
  ])
  const platform = os.platform()
  return {
    collectedAt: Date.now(),
    platform,
    memory: { totalBytes: memory.totalMemory, availableBytes: memory.availableMemory },
    cpu: {
      coreCount: memory.cpuCoreCount,
      ...cpu,
      // os.loadavg() is always zero on Windows, which would read as an idle machine.
      loadAverage1m: platform === 'win32' ? null : memory.loadAverage1m
    },
    agents
  }
}

async function sampleCpuBusyRatio(): Promise<{ busyRatio: number | null; sampleMs: number }> {
  const before = readCoreTimes()
  const startedAt = performance.now()
  await delay(CPU_SAMPLE_MS)
  const busyRatio = cpuBusyRatio(before, readCoreTimes())
  return { busyRatio, sampleMs: Math.round(performance.now() - startedAt) }
}

// On Windows `sys` already holds interrupt time, so adding `irq` would count it twice.
const readCoreTimes = (): CpuCoreTimes[] =>
  os.cpus().map(({ times }) => (os.platform() === 'win32' ? { ...times, irq: 0 } : times))
