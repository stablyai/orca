import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  CommandOf,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { BatchableDurableProfileStateMutation } from '../../loading-store/store-runtime-state'
import { withdrawPane, type TerminalTopologyCommitContext } from '../terminal-topology-commit'

export type UnstartedPaneKept = 'bound' | 'starting'

/** Recheck inside the write queue; bindings or starts that arrived meanwhile preserve the pane. */
export function withdrawUnstartedPane(
  hostId: WorkspaceSessionPartitionId,
  pane: CommandOf<'closePane'>,
  context: TerminalTopologyCommitContext,
  stillStarting: () => boolean
): () => BatchableDurableProfileStateMutation<LayoutRefusalCode | UnstartedPaneKept | null> {
  const withdraw = withdrawPane(hostId, pane, context)
  return () => {
    const layout = context.getSession(hostId).terminalLayoutsByTabId?.[pane.tabId]
    if (layout?.ptyIdsByLeafId?.[pane.leafId]) {
      return { value: 'bound', persist: false }
    }
    return stillStarting() ? { value: 'starting', persist: false } : withdraw()
  }
}
