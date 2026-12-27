import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { hasValidMobileTerminalTabIdentity } from '../../session-lifecycle/projection/mobile-terminal-tab-pane-key'

export type FloatingPtyBinding = { tabId: string; paneKey: string }

export function indexFloatingSnapshotPtyBindings(
  snapshot: RuntimeMobileSessionTabsSnapshot | undefined,
  paneKeyForTab: (tab: RuntimeMobileSessionTerminalTab) => string
): Map<string, FloatingPtyBinding> {
  const bindings = new Map<string, FloatingPtyBinding>()
  for (const tab of snapshot?.tabs ?? []) {
    if (tab.type !== 'terminal' || !hasValidMobileTerminalTabIdentity(tab)) {
      continue
    }
    if (tab.ptyId) {
      bindings.set(tab.ptyId, { tabId: tab.parentTabId, paneKey: paneKeyForTab(tab) })
    }
    for (const [leafId, ptyId] of Object.entries(tab.parentLayout?.ptyIdsByLeafId ?? {})) {
      if (isTerminalLeafId(leafId) && !isValidTerminalTabId(tab.parentTabId)) {
        continue
      }
      bindings.set(ptyId, {
        tabId: tab.parentTabId,
        paneKey: isTerminalLeafId(leafId)
          ? makePaneKey(tab.parentTabId, leafId)
          : `${tab.parentTabId}:${/^pane:(\d+)$/.exec(leafId)?.[1] ?? leafId}`
      })
    }
  }
  return bindings
}
