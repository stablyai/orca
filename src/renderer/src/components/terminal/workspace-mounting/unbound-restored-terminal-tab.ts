import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { terminalProviderSessionIsGone } from '../provider-snapshots/terminal-provider-gone-sessions'

export type UnboundRestoredTabState = Pick<
  AppState,
  'ptyIdsByTabId' | 'terminalLayoutsByTabId' | 'pendingStartupByTabId'
>

function hasLiveRestoredPtyId(ptyId: string | null | undefined): boolean {
  return typeof ptyId === 'string' && ptyId.length > 0 && !terminalProviderSessionIsGone(ptyId)
}

/**
 * A saved tab with no live PTY anywhere and nothing queued to start. Mounting it hidden would only
 * start a fresh shell or a fresh agent nobody asked for; with many such tabs one worktree activation
 * can exhaust the host's process limit (#39166). These wait until shown.
 */
export function isUnboundRestoredTerminalTab(
  tab: Pick<
    TerminalTab,
    'id' | 'ptyId' | 'launchAgent' | 'restoredFromSession' | 'agentLaunchPane'
  >,
  state: UnboundRestoredTabState
): boolean {
  // Tabs created this session carry neither marker, so their hidden starts keep mounting as before.
  if (tab.restoredFromSession !== true && !tab.launchAgent) {
    return false
  }
  if (
    hasLiveRestoredPtyId(tab.ptyId) ||
    tab.agentLaunchPane ||
    state.pendingStartupByTabId[tab.id] !== undefined
  ) {
    return false
  }
  const tabPtyIds = state.ptyIdsByTabId[tab.id]
  if (tabPtyIds?.some((ptyId) => hasLiveRestoredPtyId(ptyId))) {
    return false
  }
  // A saved leaf binding may still reattach to a live session unless the provider reported it gone.
  const leafPtyIds = state.terminalLayoutsByTabId[tab.id]?.ptyIdsByLeafId
  return !leafPtyIds || Object.values(leafPtyIds).every((ptyId) => !hasLiveRestoredPtyId(ptyId))
}
