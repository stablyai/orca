// Main starts window-drawn tabs under their IDs after recording them; panes attach (D1b-1). A saved resume keeps the window's spawn (L251).

import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  CommandOf,
  LayoutApplyReply
} from '../../../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowTabCreateReply } from '../../../../../../shared/rpc-contract/terminal/window-tab-start-params'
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
  return !tab.ptyId && tabStartRunsInMain(state, tab, state.pendingStartupByTabId[tab.id])
}

/**
 * A plain tab in a workspace this window is not showing starts at its pane's first mount, as with
 * the switch off, so main only writes it. A startup or window-only cwd rides the one create call.
 */
export function windowTabStartsAtFirstConnect(state: AppState, tab: TerminalTab): boolean {
  return (
    tab.worktreeId !== state.activeWorktreeId &&
    state.pendingStartupByTabId[tab.id] === undefined &&
    !state.pendingInitialCwdByTabId[tab.id] &&
    !tab.shellOverride
  )
}

/** From the tab's own facts, so a reload or relaunch decides as the tab's creator did. */
export function tabStartRunsInMain(
  state: AppState,
  tab: Pick<TerminalTab, 'worktreeId' | 'forceHostRuntime' | 'shellOverride'>,
  startup: Parameters<typeof startupNeedsWindowSpawn>[0]
): boolean {
  return (
    !tab.forceHostRuntime &&
    // SSH and WSL starts keep the window's spawn and its prompts until L252.
    !getRemoteConnectionIdForWorktree(state, tab.worktreeId) &&
    !worktreeUsesWslPath(state, tab.worktreeId) &&
    (tab.shellOverride === undefined || isSupportedWindowsShellOverride(tab.shellOverride)) &&
    !startupNeedsWindowSpawn(startup)
  )
}

/** Whether the selected startup route reaches a runtime createTerminal call that applies the shell wrapper. */
export function tabStartUsesRuntimeCreate(
  state: AppState,
  tab: Pick<TerminalTab, 'worktreeId' | 'forceHostRuntime' | 'shellOverride'>,
  startup: Parameters<typeof startupNeedsWindowSpawn>[0]
): boolean {
  return (
    Boolean(getRemoteConnectionIdForWorktree(state, tab.worktreeId)) ||
    tab.forceHostRuntime === true ||
    tabStartRunsInMain(state, tab, startup)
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

/**
 * One call: main writes the tab as the window drew it and starts its first terminal under the
 * pane's start gate, so no other window or phone finds it unstarted. Answered as `layout.apply` is.
 */
export function createWindowTabInMain(
  store: StartStore,
  tab: TerminalTab,
  command: CommandOf<'createTerminalTab'> & { tabId: string; leafId: string },
  startup: TabStartup | undefined
): Promise<LayoutApplyReply> {
  const state = store.getState()
  const { leafId } = command
  const paneKey = makePaneKey(tab.id, leafId)
  const cwd = state.pendingInitialCwdByTabId[tab.id] ?? tab.startupCwd
  const written: LayoutApplyReply = { ok: true, result: { tabId: tab.id, leafId, paneKey } }
  return callRuntimeRpc<WindowTabCreateReply & { frameSeq?: number }>(
    { kind: 'local' },
    'terminal.create',
    {
      worktree: `id:${tab.worktreeId}`,
      windowTab: true,
      tabId: tab.id,
      leafId,
      ...(cwd ? { cwd } : {}),
      ...(tab.shellOverride ? { shell: tab.shellOverride } : {}),
      ...windowTabStartupParams(startup),
      windowTabCreate: command
    }
  ).then(
    (reply): LayoutApplyReply => {
      const { frameSeq } = reply
      if ('refused' in reply) {
        // Nothing was written or started: the refusal closes the tab, which drops its latch.
        return { ok: false, code: reply.refused, frameSeq }
      }
      // Main ran it, or may have: never return the startup, a second run is worse.
      mainTookStartup(store, tab.id, startup)
      settlePaneStartOwner(
        paneKey,
        'main',
        'startFailure' in reply ? reply.startFailure : undefined
      )
      return { ...written, frameSeq }
    },
    (error: unknown): LayoutApplyReply => {
      const message = error instanceof Error ? error.message : String(error)
      if (message === 'host_not_owned') {
        // Main wrote and started nothing: a twin's paired server may hold it (the window starts it), else it closes.
        return { ok: false, code: 'host_not_owned' }
      }
      // A failed call may have written and started it: as a start main may have run.
      mainTookStartup(store, tab.id, startup)
      settlePaneStartOwner(paneKey, 'main', message)
      return written
    }
  )
}
