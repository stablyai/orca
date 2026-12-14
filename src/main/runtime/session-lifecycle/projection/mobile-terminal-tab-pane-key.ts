import { isTerminalLeafId, makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'

/** Whether a terminal row carries an identity that can form a pane key without violating `makePaneKey`. */
export function hasValidMobileTerminalTabIdentity(tab: {
  parentTabId: string
  leafId: string
}): boolean {
  if (
    typeof tab.parentTabId !== 'string' ||
    tab.parentTabId.length === 0 ||
    typeof tab.leafId !== 'string' ||
    tab.leafId.length === 0
  ) {
    return false
  }
  return !isTerminalLeafId(tab.leafId) || isValidTerminalTabId(tab.parentTabId)
}

export function warnInvalidMobileTerminalTab(
  context: string,
  worktree: string,
  tab: { id: string; parentTabId: string; leafId: string }
): void {
  console.warn(`[${context}] skipping terminal row with invalid identity`, {
    worktree,
    id: tab.id,
    parentTabId: tab.parentTabId,
    leafId: tab.leafId
  })
}

/** Single-pass validation and pane-key resolution for a mobile terminal tab row. */
export function resolveValidMobileTerminalTabPaneKey(tab: {
  parentTabId: string
  leafId: string
}): string | null {
  if (
    typeof tab.parentTabId !== 'string' ||
    tab.parentTabId.length === 0 ||
    typeof tab.leafId !== 'string' ||
    tab.leafId.length === 0
  ) {
    return null
  }
  if (isTerminalLeafId(tab.leafId)) {
    return isValidTerminalTabId(tab.parentTabId) ? `${tab.parentTabId}:${tab.leafId}` : null
  }
  const legacyPaneId = /^pane:(\d+)$/.exec(tab.leafId)?.[1] ?? null
  return `${tab.parentTabId}:${legacyPaneId ?? tab.leafId}`
}

/** The pane key hooks and status rows name a terminal tab of a session snapshot by: its stable pane
 *  id, or a legacy numeric pane (`pane:1`) as `<tabId>:1`. */
export function mobileTerminalTabPaneKey(tab: { parentTabId: string; leafId: string }): string {
  const legacyPaneId = /^pane:(\d+)$/.exec(tab.leafId)?.[1] ?? null
  return isTerminalLeafId(tab.leafId)
    ? makePaneKey(tab.parentTabId, tab.leafId)
    : `${tab.parentTabId}:${legacyPaneId ?? tab.leafId}`
}
