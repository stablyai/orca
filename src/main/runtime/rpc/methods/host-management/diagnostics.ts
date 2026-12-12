import { defineMethod } from '../../core'
import { recoverIncompleteLocalPtyRegistry } from '../../../../memory/hydrate-local-pty-registry'
import { toPairedMemoryReply } from '../../../../memory/memory-snapshot-paired-reply'

export const DIAGNOSTICS_METHODS = [
  defineMethod({
    name: 'diagnostics.memory',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime, caller }) => {
      // Paired machines get terminals only, as before; chat detail stays on this machine for now.
      if (caller?.kind !== 'local-cli' && caller?.kind !== 'desktop') {
        return toPairedMemoryReply(await runtime.getMemorySnapshot())
      }
      const incomplete = recoverIncompleteLocalPtyRegistry()
      const snapshot = await runtime.getMemorySnapshot()
      return incomplete ? { ...snapshot, terminalRegistryIncomplete: true as const } : snapshot
    }
  })
]
