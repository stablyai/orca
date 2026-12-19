import { DiagnosticsMemoryParams } from '../../../../../shared/rpc-contract/host-management/diagnostics-memory-params'
import { defineMethod } from '../../core'
import { recoverIncompleteLocalPtyRegistry } from '../../../../memory/hydrate-local-pty-registry'
import { toPairedMemoryReply } from '../../../../memory/memory-snapshot-paired-reply'

export const DIAGNOSTICS_METHODS = [
  defineMethod({
    name: 'diagnostics.memory',
    permission: 'workspace',
    share: 'not-shared',
    params: DiagnosticsMemoryParams,
    handler: async (params, { runtime, caller }) => {
      // Paired machines get terminals only unless they opt in with includeAgents: true.
      if (caller?.kind !== 'local-cli' && caller?.kind !== 'desktop') {
        return toPairedMemoryReply(await runtime.getMemorySnapshot(), {
          includeAgents: params.includeAgents === true
        })
      }
      const incomplete = recoverIncompleteLocalPtyRegistry()
      const snapshot = await runtime.getMemorySnapshot()
      return incomplete ? { ...snapshot, terminalRegistryIncomplete: true as const } : snapshot
    }
  })
]
