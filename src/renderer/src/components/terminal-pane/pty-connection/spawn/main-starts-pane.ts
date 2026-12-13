import { useAppStore } from '@/store/index'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { paneStartOwner } from '@/store/terminals/tabs/creation/pane-start-owner'
import { tabStartRunsInMain } from '@/store/terminals/tabs/creation/window-tab-start-in-main'

/** Whether main starts this pane's terminal: a layout-owner build, and main owns the workspace. */
export function mainStartsPane(session: {
  deps: ConnectPanePtySession['deps']
  cacheKey?: string
  runtimeEnvironmentId?: string | null
}): boolean {
  return (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    !session.runtimeEnvironmentId &&
    // Main handed a twin's start back: the window starts it as today from then on.
    (session.cacheKey === undefined || paneStartOwner(session.cacheKey) !== 'window') &&
    !runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), session.deps.worktreeId)
  )
}

/**
 * The one rule for "main starts and restarts this local pane": main accepted this window's own
 * start of it, or the pane's durable facts (the switch, the workspace's host, the tab's own
 * fields, as `windowTabStartsInMain` reads them, and no saved shell) say so, which a reload or
 * relaunch decides the same.
 */
export function mainStartsLocalPane(
  session: ConnectPanePtySession,
  startup: ConnectPanePtySession['paneStartup'] = session.paneStartup
): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  if (!mainStartsPane(session) || session.unservedSshTargetId || session.legacyRelayBridgePtyId) {
    return false
  }
  if (paneStartOwner(session.cacheKey) === 'main') {
    return true
  }
  const state = useAppStore.getState()
  const tab = state.tabsByWorktree[session.deps.worktreeId]?.find(
    (candidate) => candidate.id === session.deps.tabId
  )
  // Main's restore start does not carry a saved shell: such a pane keeps the window's start.
  if (tab?.shellOverride !== undefined) {
    return false
  }
  return tabStartRunsInMain(
    state,
    {
      worktreeId: session.deps.worktreeId,
      forceHostRuntime: tab?.forceHostRuntime
    },
    startup
  )
}

/** A window tab main was asked to start: its view only attaches, whatever its captured startup. */
export function mainRunsPaneStart(paneKey: string): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  const owner = paneStartOwner(paneKey)
  return owner === 'asking' || owner === 'main'
}

/** A hidden pane's start through main waits for its first view, as a hidden agent resume does (#29459). */
export function startMainPaneOnFirstView(session: ConnectPanePtySession, start: () => void): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  session.mainPaneStartOnReveal = () => {
    session.mainPaneStartOnReveal = null
    start()
  }
}
