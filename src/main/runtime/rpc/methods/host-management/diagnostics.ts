import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { HostMemory } from '#shared/diagnostics/process-stats-types'
import { DiagnosticsMemoryParams } from '../../../../../shared/rpc-contract/host-management/diagnostics-memory-params'
import { defineMethod } from '../../core'
import { readHostLoad } from '../../../../memory/host-load'
import { toPairedMemoryReply } from '../../../../memory/memory-snapshot-paired-reply'
import {
  sampleDiagnosticsCpuUsage,
  type DiagnosticsCpuUsage
} from '../../../../memory/host-cpu-usage'

function withCpuUsage(host: HostMemory, sample: DiagnosticsCpuUsage): HostMemory {
  const base: HostMemory = { ...host, cpuUsagePercent: sample.hostCpuUsagePercent }
  if (sample.container) {
    base.containerCpuUsagePercent = sample.container.containerCpuUsagePercent
    base.containerCpuLimitCores = sample.container.containerCpuLimitCores
    base.containerCpuLimitBasis = sample.container.containerCpuLimitBasis
  }
  return base
}

export const DIAGNOSTICS_METHODS = [
  defineMethod({
    name: 'diagnostics.hostLoad',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: null,
    handler: (): Promise<RpcResultByMethod['diagnostics.hostLoad']> => readHostLoad()
  }),
  defineMethod({
    name: 'diagnostics.memory',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: DiagnosticsMemoryParams,
    handler: async (
      params,
      { runtime, caller, signal }
    ): Promise<RpcResultByMethod['diagnostics.memory']> => {
      // The samplers never reject; abort clears the 100ms timer if the snapshot fails first.
      const abort = new AbortController()
      const combined = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal
      const sampling = sampleDiagnosticsCpuUsage(combined)
      try {
        const snapshot = await runtime.parts.host.getMemorySnapshot()
        // Paired machines get terminals only unless they opt in with includeAgents: true.
        const reply =
          caller?.kind === 'local-cli' || caller?.kind === 'desktop'
            ? snapshot
            : toPairedMemoryReply(snapshot, { includeAgents: params.includeAgents === true })
        return { ...reply, host: withCpuUsage(reply.host, await sampling) }
      } finally {
        abort.abort()
      }
    }
  })
]
