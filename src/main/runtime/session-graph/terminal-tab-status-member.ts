// How one terminal tab of a session snapshot becomes a window's status member.

import type { RuntimeMobileSessionTerminalTab } from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  hasValidMobileTerminalTabIdentity,
  warnInvalidMobileTerminalTab
} from '../session-lifecycle/projection/mobile-terminal-tab-pane-key'
import { isTabWide } from '../session-tabs/layout/main-session-tab-rows'
import type { RendererStatusMember } from './renderer-status-replica'

/** The pane a tab's status belongs to, or null (with a warning for a broken identity) when it has none. */
export function terminalTabStatusPaneKey(
  worktreeId: string,
  tab: RuntimeMobileSessionTerminalTab
): string | null {
  if (!isTerminalLeafId(tab.leafId)) {
    return null
  }
  if (!hasValidMobileTerminalTabIdentity(tab)) {
    warnInvalidMobileTerminalTab('session-graph', worktreeId, tab)
    return null
  }
  return makePaneKey(tab.parentTabId, tab.leafId)
}

/** A binding the window sent wins, including an explicit null for a pane without a process. */
export function boundRendererPtyId(
  rawBindings: ReadonlyMap<string, string | null>,
  paneKey: string,
  unboundPtyId: string | null
): string | null {
  return rawBindings.has(paneKey) ? rawBindings.get(paneKey)! : unboundPtyId
}

export function storedTabStatusMember(
  paneKey: string,
  worktreeId: string,
  tab: RuntimeMobileSessionTerminalTab,
  livePaneTitle: string | null | undefined,
  rawBindings: ReadonlyMap<string, string | null>
): RendererStatusMember {
  const leafTitle = livePaneTitle?.trim() || tab.parentLayout?.titlesByLeafId?.[tab.leafId]?.trim()
  return {
    paneKey,
    leafId: tab.leafId,
    worktreeId,
    rendererPtyId: boundRendererPtyId(rawBindings, paneKey, tab.ptyId ?? null),
    // What hides a Claude management title's status, as the window's rows named it.
    statusSuppressionTitle: leafTitle || (isTabWide(tab) ? tab.title : '')
  }
}
