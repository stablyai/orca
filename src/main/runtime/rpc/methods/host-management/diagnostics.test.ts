import { describe, expect, it, vi } from 'vitest'
import type { MemorySnapshot } from '#shared/diagnostics/process-stats-types'
import { recordPairedReplyParts } from '../../../../memory/memory-snapshot-paired-reply'
import type { RpcContext } from '../../core'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { ContainerCpuDeps } from '../../../../memory/container-cpu-usage'
import { DIAGNOSTICS_METHODS } from './diagnostics'

vi.mock('../../../../memory/host-cpu-usage', { spy: true })

import {
  sampleDiagnosticsCpuUsage,
  type DiagnosticsCpuUsage
} from '../../../../memory/host-cpu-usage'

const actualHostCpuUsage = await vi.importActual<{
  sampleDiagnosticsCpuUsage: (
    signal?: AbortSignal,
    containerDeps?: ContainerCpuDeps
  ) => Promise<DiagnosticsCpuUsage>
}>('../../../../memory/host-cpu-usage')

const method = DIAGNOSTICS_METHODS[0]

function snapshot(): MemorySnapshot {
  return {
    app: {
      cpu: 0,
      memory: 0,
      main: { cpu: 0, memory: 0 },
      renderer: { cpu: 0, memory: 0 },
      other: { cpu: 0, memory: 0 },
      history: []
    },
    worktrees: [],
    host: {
      totalMemory: 100,
      freeMemory: 50,
      availableMemory: 50,
      availableMemorySource: 'free-memory',
      usedMemory: 50,
      memoryUsagePercent: 50,
      cpuCoreCount: 2,
      loadAverage1m: 0.5
    },
    processMemoryMetric: 'rss',
    totalCpu: 0,
    totalMemory: 0,
    collectedAt: 1_700_000_000_000
  }
}

function context(
  getMemorySnapshot: () => Promise<MemorySnapshot>,
  caller: RpcContext['caller'],
  signal?: AbortSignal
): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only parts.host.getMemorySnapshot.
  const runtime = { parts: { host: { getMemorySnapshot } } } as unknown as OrcaRuntimeService
  return { caller, signal, runtime }
}

const noContainer = { hostCpuUsagePercent: 25 }

describe('diagnostics.memory cpu sampling', () => {
  it('attaches host CPU and omits container fields outside a Linux container', async () => {
    vi.mocked(sampleDiagnosticsCpuUsage).mockResolvedValue(noContainer)
    const result = await method.handler(
      { includeAgents: false },
      context(async () => snapshot(), { kind: 'local-cli' })
    )
    expect(result.host.cpuUsagePercent).toBe(25)
    expect('containerCpuUsagePercent' in result.host).toBe(false)
    expect(result.host.loadAverage1m).toBe(0.5)
    expect(result.totalCpu).toBe(0)
  })

  it('passes container CPU fields through unchanged, including null and zero', async () => {
    vi.mocked(sampleDiagnosticsCpuUsage).mockResolvedValue({
      hostCpuUsagePercent: null,
      container: {
        containerCpuUsagePercent: null,
        containerCpuLimitCores: null,
        containerCpuLimitBasis: 'unavailable'
      }
    })
    const result = await method.handler(
      { includeAgents: false },
      context(async () => snapshot(), { kind: 'local-cli' })
    )
    expect(result.host.cpuUsagePercent).toBeNull()
    expect(result.host.containerCpuUsagePercent).toBeNull()
    expect(result.host.containerCpuLimitCores).toBeNull()
    expect(result.host.containerCpuLimitBasis).toBe('unavailable')

    vi.mocked(sampleDiagnosticsCpuUsage).mockResolvedValue({
      hostCpuUsagePercent: 0,
      container: {
        containerCpuUsagePercent: 0,
        containerCpuLimitCores: 0.5,
        containerCpuLimitBasis: 'cgroup-v2-quota'
      }
    })
    const idle = await method.handler(
      { includeAgents: false },
      context(async () => snapshot(), { kind: 'local-cli' })
    )
    expect(idle.host.cpuUsagePercent).toBe(0)
    expect(idle.host.containerCpuUsagePercent).toBe(0)
    expect(idle.host.containerCpuLimitCores).toBe(0.5)
    expect(idle.host.containerCpuLimitBasis).toBe('cgroup-v2-quota')
  })

  it('keeps CPU fields on the paired reply path', async () => {
    vi.mocked(sampleDiagnosticsCpuUsage).mockResolvedValue({
      hostCpuUsagePercent: 12.5,
      container: {
        containerCpuUsagePercent: 50,
        containerCpuLimitCores: 2,
        containerCpuLimitBasis: 'cgroup-v2-quota'
      }
    })
    const source = snapshot()
    source.agentProcesses = { cpu: 1, memory: 1 }
    // Recording paired parts makes toPairedMemoryReply rebuild the snapshot, as on a real host.
    recordPairedReplyParts(source, {
      rowsDiffer: false,
      hasChatOnlyRows: false,
      terminalSeries: [],
      hasPrivateMemory: false,
      readTerminalHistory: () => [],
      restoredSessionIds: new Map(),
      restoredRows: [],
      totals: { totalCpu: 0, totalMemory: 0 }
    })
    const originalHost = source.host
    const originalHostSnapshot: unknown = JSON.parse(JSON.stringify(source.host))
    const result = await method.handler(
      { includeAgents: false },
      context(async () => source, { kind: 'paired-device', deviceId: 'dev-1' })
    )
    // toPairedMemoryReply caches the rebuilt snapshot; the original host object stays untouched.
    expect(result.host).not.toBe(originalHost)
    expect(source.host).toEqual(originalHostSnapshot)
    expect('cpuUsagePercent' in source.host).toBe(false)
    expect('containerCpuUsagePercent' in source.host).toBe(false)
    // Paired replies drop agent fields and keep host CPU plus the new optional container fields.
    expect(result.agentProcesses).toBeUndefined()
    expect(result.host.cpuUsagePercent).toBe(12.5)
    expect(result.host.containerCpuUsagePercent).toBe(50)
    expect(result.host.containerCpuLimitCores).toBe(2)
    expect(result.host.containerCpuLimitBasis).toBe('cgroup-v2-quota')
    expect(result.host.loadAverage1m).toBe(0.5)
    expect(result.totalCpu).toBe(0)
    // JSON transport keeps numeric zero distinct from null and omitted.
    expect(JSON.parse(JSON.stringify(result)).host.containerCpuUsagePercent).toBe(50)
  })

  it('keeps null container fields through JSON transport, distinct from zero', async () => {
    vi.mocked(sampleDiagnosticsCpuUsage).mockResolvedValue({
      hostCpuUsagePercent: 0,
      container: {
        containerCpuUsagePercent: null,
        containerCpuLimitCores: null,
        containerCpuLimitBasis: 'unavailable'
      }
    })
    const result = await method.handler(
      { includeAgents: false },
      context(async () => snapshot(), { kind: 'paired-device', deviceId: 'dev-1' })
    )
    const transported: MemorySnapshot = JSON.parse(JSON.stringify(result))
    expect(transported.host.cpuUsagePercent).toBe(0)
    expect(transported.host.containerCpuUsagePercent).toBeNull()
    expect(transported.host.containerCpuLimitBasis).toBe('unavailable')
  })

  it('aborts the real sampler when the snapshot rejects', async () => {
    vi.mocked(sampleDiagnosticsCpuUsage).mockReset()
    vi.mocked(sampleDiagnosticsCpuUsage).mockImplementation(
      actualHostCpuUsage.sampleDiagnosticsCpuUsage
    )
    await expect(
      method.handler(
        { includeAgents: false },
        context(
          async () => {
            throw new Error('snapshot unavailable')
          },
          { kind: 'local-cli' }
        )
      )
    ).rejects.toThrow('snapshot unavailable')
    const [signal] = vi.mocked(sampleDiagnosticsCpuUsage).mock.calls[0]
    expect(signal?.aborted).toBe(true)
    // The aborted sampler settles on its own with a cancelled reading.
    await expect(vi.mocked(sampleDiagnosticsCpuUsage).mock.results[0].value).resolves.toEqual({
      hostCpuUsagePercent: null
    })
  })

  it('returns the memory snapshot with unavailable container CPU when a cgroup read never settles', async () => {
    vi.mocked(sampleDiagnosticsCpuUsage).mockReset()
    vi.mocked(sampleDiagnosticsCpuUsage).mockImplementation((signal) =>
      actualHostCpuUsage.sampleDiagnosticsCpuUsage(signal, {
        platform: 'linux',
        readFile: () => new Promise<string>(() => {}),
        readLink: () => new Promise<string>(() => {}),
        exists: async () => false
      })
    )
    vi.useFakeTimers()
    try {
      let settled = false
      // No caller signal: the handler must not depend on the client cancelling.
      const pending = method.handler(
        { includeAgents: false },
        context(async () => snapshot(), { kind: 'local-cli' })
      )
      void pending.then(() => {
        settled = true
      })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(settled).toBe(true)
      const result = await pending
      expect(result.host.totalMemory).toBe(100)
      expect(result.collectedAt).toBe(1_700_000_000_000)
      expect(result.host.containerCpuUsagePercent).toBeNull()
      expect(result.host.containerCpuLimitBasis).toBe('unavailable')
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts the sample timer and still rejects when the snapshot fails', async () => {
    let capturedSignal: AbortSignal | undefined
    vi.mocked(sampleDiagnosticsCpuUsage).mockImplementation(async (signal) => {
      capturedSignal = signal
      return new Promise<{ hostCpuUsagePercent: number | null }>((resolve) => {
        signal?.addEventListener('abort', () => resolve({ hostCpuUsagePercent: null }), {
          once: true
        })
      })
    })
    await expect(
      method.handler(
        { includeAgents: false },
        context(
          async () => {
            throw new Error('snapshot unavailable')
          },
          { kind: 'local-cli' }
        )
      )
    ).rejects.toThrow('snapshot unavailable')
    expect(capturedSignal?.aborted).toBe(true)
  })
})
