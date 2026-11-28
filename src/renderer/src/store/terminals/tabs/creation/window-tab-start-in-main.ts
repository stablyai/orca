// Main starts window-drawn tabs under their IDs after recording them; panes attach (D1b-1). A saved resume keeps the window's spawn (L251).

import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { isSupportedWindowsShellOverride } from '../../../../../../shared/shell/launch/windows-terminal-shell'
import type { AppState } from '../../../types'
import { getRemoteConnectionIdForWorktree, worktreeUsesWslPath } from './terminal-workspace-routing'
import { askMainToStartPane, settlePaneStartOwner } from './pane-start-owner'
import {
  handStartupToMain,
  mainTookStartup,
  startupBackToWindow,
  startupNeedsWindowSpawn,
  windowTabStartupParams
} from './window-tab-start-request'

type TabStartup = AppState['pendingStartupByTabId'][string]

type StartStore = {
  getState: () => AppState
}

/** Whether main starts this tab's first terminal: a local, plain tab with no terminal yet. */
export function windowTabStartsInMain(state: AppState, tab: TerminalTab): boolean {
  return (
    !tab.ptyId &&
    !tab.forceHostRuntime &&
    // SSH and WSL starts keep the window's spawn and its prompts until L252.
    !getRemoteConnectionIdForWorktree(state, tab.worktreeId) &&
    !worktreeUsesWslPath(state, tab.worktreeId) &&
    (tab.shellOverride === undefined || isSupportedWindowsShellOverride(tab.shellOverride)) &&
    !startupNeedsWindowSpawn(state.pendingStartupByTabId[tab.id])
  )
}

/**
 * Main declined having run nothing: the window's own start runs it, as before. The startup never
 * left the store, so the pane waiting on the answer runs it as it mounted.
 */
function giveWindowTabStartBack(
  tab: Pick<TerminalTab, 'id' | 'worktreeId'>,
  paneKey: string,
  startup: TabStartup | undefined
): void {
  startupBackToWindow(tab.worktreeId, tab.id, startup)
  settlePaneStartOwner(paneKey, 'window')
}

/** Asked main to start the tab's first terminal: the pane's connect waits for its answer. */
export function askMainToStartWindowTab(
  worktreeId: string,
  tabId: string,
  leafId: string,
  startup: TabStartup | undefined
): void {
  askMainToStartPane(makePaneKey(tabId, leafId))
  handStartupToMain(worktreeId, tabId, startup)
}

/** Main recorded the tab, or could not: the window starts it itself. */
export function windowStartsWindowTab(
  tab: Pick<TerminalTab, 'id' | 'worktreeId'>,
  leafId: string,
  startup: TabStartup | undefined
): void {
  giveWindowTabStartBack(tab, makePaneKey(tab.id, leafId), startup)
}

/** Main holds the tab: ask it to start the first terminal; its answer settles who owns the start. */
export function startWindowTabInMain(
  store: StartStore,
  tab: TerminalTab,
  leafId: string,
  handed: TabStartup | undefined
): void {
  const state = store.getState()
  const paneKey = makePaneKey(tab.id, leafId)
  // A caller may have given the tab a startup since it was drawn; it is the one to run.
  const late = state.pendingStartupByTabId[tab.id]
  const startup = late ?? handed
  if (startupNeedsWindowSpawn(startup)) {
    // Only the window's spawn carries it.
    giveWindowTabStartBack(tab, paneKey, startup)
    return
  }
  if (late && late !== handed) {
    handStartupToMain(tab.worktreeId, tab.id, late)
  }
  const cwd = state.pendingInitialCwdByTabId[tab.id] ?? tab.startupCwd
  void callRuntimeRpc<{ terminal: { ptyId: string } }>({ kind: 'local' }, 'terminal.create', {
    worktree: `id:${tab.worktreeId}`,
    windowTab: true,
    tabId: tab.id,
    leafId,
    ...(cwd ? { cwd } : {}),
    ...(tab.shellOverride ? { shell: tab.shellOverride } : {}),
    ...windowTabStartupParams(startup)
  }).then(
    () => {
      mainTookStartup(store, tab.id, startup)
      settlePaneStartOwner(paneKey, 'main')
    },
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      if (message === 'host_not_owned') {
        // Main started nothing and does not hold the tab.
        giveWindowTabStartBack(tab, paneKey, startup)
        return
      }
      // Never return startup after main may have run it: duplicate execution is worse.
      mainTookStartup(store, tab.id, startup)
      // Another owner's terminal runs in the pane: the pane attaches to it, which never ran this.
      settlePaneStartOwner(
        paneKey,
        'main',
        message === 'terminal_pane_owner_changed' ? undefined : message
      )
    }
  )
}
