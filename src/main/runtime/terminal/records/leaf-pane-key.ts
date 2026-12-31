import type { RuntimeSyncedLeaf } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'

/** The key a pane's agent status is filed under; a pane without a stable id has only its runtime number. */
export function leafPaneKey(
  leaf: Pick<RuntimeSyncedLeaf, 'tabId' | 'leafId' | 'paneRuntimeId'>
): string {
  return isTerminalLeafId(leaf.leafId)
    ? makePaneKey(leaf.tabId, leaf.leafId)
    : `${leaf.tabId}:${leaf.paneRuntimeId}`
}
