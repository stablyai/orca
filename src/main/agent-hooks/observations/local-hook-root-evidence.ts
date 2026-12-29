import type { AgentHookServer } from '../server/agent-hook-server'
import {
  createLocalHookPaneRootResolver,
  createLocalPtyInventoryReader,
  createLocalTmuxManagedPtyResolver
} from './local-tmux-managed-pty'
import { createLocalHookRootEvidenceReader } from '../../../shared/agent-hook-listener/presence/hook-process-root-evidence-reader'
import { getPtyIdForPaneKey } from '../../pty/pane/key-state'
import { getLocalPtyProvider } from '../../providers/pty/registry'
import { createWindowsHookRootEvidenceReader } from './windows-hook-root-evidence'

/** Hooks posted on this host name panes its own provider owns; their roots come from that
 *  provider's inventory, read lazily because daemon swaps replace the provider. */
export function installLocalHookRootEvidence(server: AgentHookServer, desktop: boolean): void {
  const readInventory = createLocalPtyInventoryReader({
    getPtyId: getPtyIdForPaneKey,
    listProcesses: () => getLocalPtyProvider().listProcesses()
  })
  const resolveRoot = createLocalHookPaneRootResolver(readInventory)
  server.setHookRootEvidenceReader(
    process.platform === 'win32'
      ? createWindowsHookRootEvidenceReader(resolveRoot)
      : createLocalHookRootEvidenceReader(resolveRoot)
  )
  if (desktop) {
    server.setTmuxManagedPtyResolver(createLocalTmuxManagedPtyResolver(readInventory))
  }
}
