import { useAppStore } from '@/store/index'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { isRemoteClientLayoutWorkspace } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PtyConnectionDeps } from '../pty-connection-deps'
import type { PtyPaneStartup } from '../startup/pty-pane-startup'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { paneStartOwner } from '@/store/terminals/tabs/creation/pane-start-owner'
import { tabStartRunsInMain } from '@/store/terminals/tabs/creation/window-tab-start-in-main'

/** True when this pane belongs to a paired server advertising layout.remoteClient.v1 (server main owns starts/sleep). */
export function isPureClientPairedPane(session: {
  deps: PtyConnectionDeps
  cacheKey?: string
  runtimeEnvironmentId?: string | null
}): boolean {
  if (session.cacheKey !== undefined && paneStartOwner(session.cacheKey) === 'window') {
    return false
  }
  const envId =
    session.runtimeEnvironmentId ??
    runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), session.deps.worktreeId)
  return Boolean(envId && isRemoteClientLayoutWorkspace(envId, session.deps.worktreeId))
}

/** Whether main (local or layout.remoteClient.v1 server) starts this pane's terminal. */
export function mainStartsPane(session: {
  deps: PtyConnectionDeps
  cacheKey?: string
  runtimeEnvironmentId?: string | null
}): boolean {
  // Main handed a twin's start back: the window starts it as today from then on.
  if (session.cacheKey !== undefined && paneStartOwner(session.cacheKey) === 'window') {
    return false
  }
  const envId =
    session.runtimeEnvironmentId ??
    runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), session.deps.worktreeId)
  if (envId) {
    return isRemoteClientLayoutWorkspace(envId, session.deps.worktreeId)
  }
  return true
}

type MainStartsPaneSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    'paneStartup' | 'runtimeEnvironmentId' | 'unservedSshTargetId' | 'legacyRelayBridgePtyId'
  >

/**
 * The one rule for "main starts and restarts this local pane": main accepted this window's own
 * start of it, or the pane's durable facts (the switch, the workspace's host, the tab's own
 * fields, as `windowTabStartsInMain` reads them, and no saved shell) say so, which a reload or
 * relaunch decides the same.
 */
export function mainStartsLocalPane(
  session: MainStartsPaneSession,
  startup: PtyPaneStartup = session.paneStartup
): boolean {
  if (
    session.runtimeEnvironmentId ||
    !mainStartsPane(session) ||
    session.unservedSshTargetId ||
    session.legacyRelayBridgePtyId ||
    runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), session.deps.worktreeId)
  ) {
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
  const owner = paneStartOwner(paneKey)
  return owner === 'asking' || owner === 'main'
}

export type MainStartsPane = {
  mainPaneStartOnReveal?: (() => void) | null
}

/** A hidden pane's start through main waits for its first view, as a hidden agent resume does (#29459). */
export function startMainPaneOnFirstView(session: MainStartsPane, start: () => void): void {
  session.mainPaneStartOnReveal = () => {
    session.mainPaneStartOnReveal = null
    start()
  }
}
