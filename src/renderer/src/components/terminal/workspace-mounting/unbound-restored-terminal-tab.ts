import type { AppState } from '@/store/types'
import { isRemoteExecutionHostPtyId } from '#shared/execution-host/remote-execution-host-pty-id'
import { parsePtySessionId } from '#shared/terminal/pty/lifecycle/pty-session-id-format'
import { paneKeyOf } from '#shared/workspace-layout/workspace-layout-model'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import {
  terminalProviderSessionIsGone,
  terminalProviderSessionProbePending
} from '../provider-snapshots/terminal-provider-gone-sessions'

export type UnboundRestoredTabState = Pick<
  AppState,
  'ptyIdsByTabId' | 'terminalLayoutsByTabId' | 'pendingStartupByTabId'
>

type RestoredTab = Pick<
  TerminalTab,
  'id' | 'ptyId' | 'launchAgent' | 'restoredFromSession' | 'agentLaunchPane'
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
  tab: RestoredTab,
  state: UnboundRestoredTabState
): boolean {
  // Tabs created this session carry neither marker, so their hidden starts keep mounting as before.
  if (!tab.restoredFromSession && !tab.launchAgent) {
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

// Mounting a sleeping pane before its probe settles pins an empty terminal until the tab closes.
export function shouldDeferHiddenRestoredTab(
  tab: RestoredTab,
  state: UnboundRestoredTabState & Pick<AppState, 'terminalPaneStartsByPaneKey'>
): boolean {
  if (isUnboundRestoredTerminalTab(tab, state)) {
    return true
  }
  const layout = state.terminalLayoutsByTabId[tab.id]
  const root = layout?.root
  const ptyId =
    tab.ptyId ?? (root?.type === 'leaf' ? layout.ptyIdsByLeafId?.[root.leafId] : undefined)
  if (
    !ptyId ||
    !terminalProviderSessionProbePending(ptyId) ||
    !tab.restoredFromSession ||
    tab.agentLaunchPane ||
    state.pendingStartupByTabId[tab.id] !== undefined ||
    isRemoteExecutionHostPtyId(ptyId) ||
    parsePtySessionId(ptyId).worktreeId === null
  ) {
    return false
  }
  return (
    root?.type === 'leaf' &&
    state.terminalPaneStartsByPaneKey[paneKeyOf(tab.id, root.leafId)]?.status === 'sleeping' &&
    layout.ptyIdsByLeafId?.[root.leafId] === ptyId &&
    Object.values(layout.ptyIdsByLeafId).every((id) => id === ptyId) &&
    !state.ptyIdsByTabId[tab.id]?.some((id) => id !== ptyId)
  )
}
