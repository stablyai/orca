// Main-owned handle close commits pane/tab retirement before stopping ended terminals; no window or phone row is required.

import type { RuntimeTerminalClose } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { MainSurfacePublisher } from '../../terminal/surface/main-terminal-surface-publisher'
import { startedMainTerminalSurfaces } from '../../terminal/surface/main-terminal-surfaces'
import type { ExplicitCloseStop } from '../terminal-retirement/explicit-terminal-close-pty-stops'
import { closeInMainLayout, type MainLayoutCloseHost } from './main-layout-close-command'

type HandleTarget = { worktreeId: string; ptyId: string | null; tabId?: string; leafId?: string }

export type MainHandleCloseHost = {
  runtime: object
  /** The handle's live terminal, when it names one. */
  livePty: () => { ptyId: string; worktreeId: string } | null
  /** The handle's pane in the runtime graph; throws as a stale handle does. */
  liveLeaf: () => { worktreeId: string; tabId: string; leafId: string; ptyId: string | null }
  applyLayoutCommand: MainLayoutCloseHost['applyLayoutCommand']
  /** The tab's dormant SSH relay session, which a tab close also ends. */
  remoteSessionIdOf: (worktreeId: string, tabId: string) => string | undefined
  /** Whether its host certified the terminal exited; lost contact is not that. */
  exited: (ptyId: string) => boolean
  connectedPtys: () => Iterable<{ ptyId: string; spawnPaneKey?: string | null }>
  stop: (ptyIds: string[], addressedPtyId: string) => Promise<ExplicitCloseStop>
  describe: (
    handle: string,
    tabId: string,
    ptyId: string | null,
    stop: ExplicitCloseStop
  ) => RuntimeTerminalClose
}

/** Reads main's layout, starts in flight, and terminals the layout has yet to bind. */
function mayRunIn(
  host: MainHandleCloseHost,
  surfaces: MainSurfacePublisher,
  tabId: string,
  leafId: string | null
): boolean {
  const covers = (pane: { leafId: string }): boolean => leafId === null || pane.leafId === leafId
  return (
    surfaces
      .panesOfTab(tabId)
      .some(
        (pane) =>
          covers(pane) &&
          ((pane.ptyId !== null && !host.exited(pane.ptyId)) ||
            surfaces.paneOf(tabId, pane.leafId)?.starting === true)
      ) ||
    [...host.connectedPtys()].some(({ ptyId, spawnPaneKey }) => {
      const pane = parsePaneKey(spawnPaneKey ?? '')
      return pane?.tabId === tabId && covers(pane) && surfaces.findPaneForPty(ptyId) === null
    })
  )
}

/** Close the handle's pane or whole/last-pane tab in main layout; null falls back for unowned workspaces or paneless pane closes. */
export async function closeMainOwnedPaneByHandle(
  host: MainHandleCloseHost,
  handle: string,
  wholeTab: boolean
): Promise<RuntimeTerminalClose | null> {
  const surfaces = startedMainTerminalSurfaces(host.runtime)
  if (!surfaces) {
    return null
  }
  // The graph takes main's latest panes first, so a handle names what main holds now.
  surfaces.republish()
  const target: HandleTarget = host.livePty() ?? host.liveLeaf()
  if (!surfaces.ownsWorkspace(target.worktreeId)) {
    return null
  }
  const pane =
    target.tabId && target.leafId
      ? { tabId: target.tabId, leafId: target.leafId }
      : target.ptyId
        ? surfaces.findPaneForPty(target.ptyId)
        : null
  const close = pane
    ? await closeInMainLayout(
        {
          panesOfTab: (tabId) => surfaces.panesOfTab(tabId),
          applyLayoutCommand: host.applyLayoutCommand,
          remoteSessionIdOf: (tabId) => host.remoteSessionIdOf(target.worktreeId, tabId),
          liveness: {
            exited: host.exited,
            mayRun: (tabId, leafId) => mayRunIn(host, surfaces, tabId, leafId)
          },
          stop: host.stop
        },
        {
          worktreeId: target.worktreeId,
          tabId: pane.tabId,
          leafId: pane.leafId,
          wholeTab,
          addressedPtyId: target.ptyId,
          stopEnded: true,
          recordClose: 'user'
        }
      )
    : null
  if (!pane || !close) {
    // A terminal in no pane of main's layout has no tab to close; a pane close still stops it.
    if (wholeTab || !target.ptyId) {
      throw new Error('terminal_handle_stale')
    }
    return null
  }
  // A pane a concurrent close already took is a stale handle.
  if (close.outcome === 'gone') {
    throw new Error('terminal_handle_stale')
  }
  return wholeTab
    ? { handle, tabId: pane.tabId, closeMode: 'tab', ptyKilled: false }
    : host.describe(handle, pane.tabId, target.ptyId, close.addressedStop)
}
