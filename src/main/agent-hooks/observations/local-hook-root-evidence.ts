import type { AgentHookServer } from '../server/agent-hook-server'
import {
  createLocalHookPaneRootResolver,
  type LocalPtyInventoryReader
} from './local-tmux-managed-pty'
import { createLocalHookRootEvidenceReader } from '../../../shared/agent-hook-listener/presence/hook-process-root-evidence-reader'
import { getPtyIdForPaneKey } from '../../ipc/pty/pane/key-state'
import { getLocalPtyProvider, getRegisteredRexPtyProvider } from '../../ipc/pty/provider/registry'
import { createLocalHookInventoryReader } from './local-hook-inventory'
import { createWindowsHookRootEvidenceReader } from './windows-hook-root-evidence'

/** Hooks posted on this host name panes its own provider owns; their roots come from that
 *  provider's inventory, read lazily because daemon swaps replace the provider. */
export function installLocalHookRootEvidence(server: AgentHookServer): LocalPtyInventoryReader {
  const readInventory = createLocalHookInventoryReader({
    getPtyId: getPtyIdForPaneKey,
    getStandard: getLocalPtyProvider,
    getRex: getRegisteredRexPtyProvider
  })
  const resolveRoot = createLocalHookPaneRootResolver(readInventory)
  server.setHookRootEvidenceReader(
    process.platform === 'win32'
      ? createWindowsHookRootEvidenceReader(resolveRoot)
      : createLocalHookRootEvidenceReader(resolveRoot)
  )
  return readInventory
}
