import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'

/** The pane key hooks and status rows name a terminal tab of a session snapshot by: its stable pane
 *  id, or a legacy numeric pane (`pane:1`) as `<tabId>:1`. */
export function mobileTerminalTabPaneKey(tab: { parentTabId: string; leafId: string }): string {
  const legacyPaneId = /^pane:(\d+)$/.exec(tab.leafId)?.[1] ?? null
  return isTerminalLeafId(tab.leafId)
    ? makePaneKey(tab.parentTabId, tab.leafId)
    : `${tab.parentTabId}:${legacyPaneId ?? tab.leafId}`
}
