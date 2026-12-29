import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { DiagnosticsMemoryParams } from '../../../../../shared/rpc-contract/host-management/diagnostics-memory-params'
import { defineMethod } from '../../core'
import { toPairedMemoryReply } from '../../../../memory/memory-snapshot-paired-reply'
import { sampleHostCpuUsage } from '../../../../memory/host-cpu-usage'

export const DIAGNOSTICS_METHODS = [
  defineMethod({
    name: 'diagnostics.memory',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: DiagnosticsMemoryParams,
    handler: async (
      params,
      { runtime, caller }
    ): Promise<RpcResultByMethod['diagnostics.memory']> => {
      const [snapshot, cpuUsagePercent] = await Promise.all([
        runtime.parts.host.getMemorySnapshot(),
        sampleHostCpuUsage()
      ])
      // Paired machines get terminals only unless they opt in with includeAgents: true.
      const reply =
        caller?.kind === 'local-cli' || caller?.kind === 'desktop'
          ? snapshot
          : toPairedMemoryReply(snapshot, { includeAgents: params.includeAgents === true })
      return { ...reply, host: { ...reply.host, cpuUsagePercent } }
    }
  })
]
