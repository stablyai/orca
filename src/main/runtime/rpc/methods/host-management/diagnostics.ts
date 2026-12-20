import { DiagnosticsMemoryParams } from '../../../../../shared/rpc-contract/host-management/diagnostics-memory-params'
import { defineMethod } from '../../core'
import { toPairedMemoryReply } from '../../../../memory/memory-snapshot-paired-reply'
import { MobileListStyleEventParams } from '../../../../../shared/rpc-contract/host-management/mobile-list-style-event-params'
import { recordMobileListStyleEvent } from '../../../../telemetry/mobile-client-telemetry'

export const DIAGNOSTICS_METHODS = [
  defineMethod({
    name: 'diagnostics.memory',
    permission: 'workspace',
    share: 'not-shared',
    params: DiagnosticsMemoryParams,
    handler: async (params, { runtime, caller }) => {
      const snapshot = await runtime.getMemorySnapshot()
      if (caller?.kind === 'local-cli' || caller?.kind === 'desktop') {
        return snapshot
      }
      // Paired machines get terminals only unless they opt in with includeAgents: true.
      return toPairedMemoryReply(snapshot, { includeAgents: params.includeAgents === true })
    }
  }),
  // A paired phone's list-style events; the desktop records them under its own telemetry consent.
  defineMethod({
    name: 'diagnostics.recordMobileListStyle',
    permission: 'workspace',
    share: 'not-shared',
    params: MobileListStyleEventParams,
    handler: (params, context) => {
      recordMobileListStyleEvent(context, params)
      return { recorded: true }
    }
  })
]
