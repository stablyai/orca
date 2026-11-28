// Main starts window-drawn tabs under their IDs after recording them; panes wait (D1b-1). A saved resume keeps the window's spawn (L251).

import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import { collectLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { isSupportedWindowsShellOverride } from '../../../../../../shared/shell/launch/windows-terminal-shell'
import type { AppState } from '../../../types'
import type { TerminalPaneStart } from '../../terminal-state'
import { getRemoteConnectionIdForWorktree, worktreeUsesWslPath } from './terminal-workspace-routing'
import { forgetMainStartedPane } from './main-started-pane-view'
import {
  handStartupToMain,
  startupNeedsWindowSpawn,
  takeStartupBackFromMain,
  windowTabStartupParams
} from './window-tab-start-request'

type TabStartup = AppState['pendingStartupByTabId'][string]

type StartStore = {
  getState: () => AppState
  setState: (patch: Partial<AppState>) => void
  subscribe: (listener: (state: AppState) => void) => () => void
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

/** Mark immediately so panes wait for main; startWindowTabInMain or refusal later removes the mark. */
export function markWindowTabStarting(
  store: Pick<StartStore, 'getState' | 'setState'>,
  tabId: string,
  leafId: string
): TerminalPaneStart {
  const mark: TerminalPaneStart = { status: 'starting' }
  const starts = store.getState().terminalPaneStartsByPaneKey
  store.setState({ terminalPaneStartsByPaneKey: { ...starts, [makePaneKey(tabId, leafId)]: mark } })
  return mark
}

/** Drops the window's own mark, unless main's frame replaced it. */
export function clearWindowTabMark(
  store: Pick<StartStore, 'getState' | 'setState'>,
  paneKey: string,
  mark: TerminalPaneStart
): void {
  const starts = store.getState().terminalPaneStartsByPaneKey
  if (starts[paneKey] !== mark) {
    return
  }
  const { [paneKey]: _mark, ...rest } = starts
  store.setState({ terminalPaneStartsByPaneKey: rest })
}

/**
 * Main declined the start: the startup returns to the store and the tab's pane remounts, so it
 * starts its own terminal with it, as before (a pane that mounted meanwhile captured nothing).
 */
export function giveWindowTabStartBack(
  store: StartStore,
  tab: Pick<TerminalTab, 'id' | 'worktreeId'>,
  paneKey: string,
  mark: TerminalPaneStart,
  startup: TabStartup | undefined
): void {
  takeStartupBackFromMain(store, tab.worktreeId, tab.id, paneKey, startup)
  clearWindowTabMark(store, paneKey, mark)
  if (store.getState().terminalLayoutsByTabId[tab.id]) {
    store.getState().remountTerminalTabForRecovery(tab.id)
  }
}

/** Keep the start mark until main’s binding or status arrives so the pane cannot spawn a second terminal. */
export function startWindowTabInMain(
  store: StartStore,
  tab: TerminalTab,
  leafId: string,
  mark: TerminalPaneStart,
  handed: TabStartup | undefined
): void {
  const state = store.getState()
  const paneKey = makePaneKey(tab.id, leafId)
  // A caller may have given the tab a startup since it was drawn; it is the one to run.
  const late = state.pendingStartupByTabId[tab.id]
  const startup = late ?? handed
  if (startupNeedsWindowSpawn(startup)) {
    // Only the window's spawn carries it.
    giveWindowTabStartBack(store, tab, paneKey, mark, startup)
    return
  }
  if (late) {
    handStartupToMain(store, tab.worktreeId, tab.id, paneKey, late)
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
    (reply) => releaseOnceDrawn(store, tab.id, leafId, reply?.terminal?.ptyId ?? null, mark),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      if (message === 'host_not_owned') {
        // Main started nothing and does not hold the tab.
        giveWindowTabStartBack(store, tab, paneKey, mark, startup)
        return
      }
      if (message === 'terminal_pane_owner_changed') {
        // Another owner's terminal runs in the pane; it attaches to that one, which never ran this.
        forgetMainStartedPane(paneKey)
        clearWindowTabMark(store, paneKey, mark)
        return
      }
      // Never return startup after main may have run it: duplicate execution is worse. Keep main’s failure until its frame arrives.
      forgetMainStartedPane(paneKey)
      const starts = store.getState().terminalPaneStartsByPaneKey
      if (starts[paneKey] === mark) {
        store.setState({
          terminalPaneStartsByPaneKey: {
            ...starts,
            [paneKey]: { status: 'failed', reason: message }
          }
        })
      }
    }
  )
}

/** Release on any drawn binding, main status replacement or pane removal so the mark lasts until attachment is possible. */
function releaseOnceDrawn(
  store: StartStore,
  tabId: string,
  leafId: string,
  ptyId: string | null,
  mark: TerminalPaneStart
): void {
  const paneKey = makePaneKey(tabId, leafId)
  const settled = (state: AppState): boolean => {
    const layout = state.terminalLayoutsByTabId[tabId]
    return (
      ptyId === null ||
      state.terminalPaneStartsByPaneKey[paneKey] !== mark ||
      Boolean(layout?.ptyIdsByLeafId?.[leafId]) ||
      !layout ||
      !collectLeafIds(layout.root).includes(leafId)
    )
  }
  const release = (state: AppState): void => {
    const layout = state.terminalLayoutsByTabId[tabId]
    if (!layout || !collectLeafIds(layout.root).includes(leafId)) {
      // The pane left before it attached: nothing will take its view facts.
      forgetMainStartedPane(paneKey)
    }
    clearWindowTabMark(store, paneKey, mark)
  }
  if (settled(store.getState())) {
    release(store.getState())
    return
  }
  const unsubscribe = store.subscribe((state) => {
    if (settled(state)) {
      unsubscribe()
      release(state)
    }
  })
}
