// Main-owned handle close commits pane/tab retirement before stopping ended terminals; no window or phone row is required.

import type { RuntimeTerminalClose } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { provenAbsent } from '../../terminal/surface/main-pane-verdict'
import type { MainSurfacePublisher } from '../../terminal/surface/main-terminal-surface-publisher'
import type { MainSurfaces } from '../../terminal/surface/main-surfaces-contract'
import type { ExplicitCloseStop } from '../terminal-retirement/explicit-terminal-close-pty-stops'
import { closeInMainLayout, type MainLayoutCloseHost } from './main-layout-close-command'

type HandleTarget = { worktreeId: string; ptyId: string | null; tabId?: string; leafId?: string }

export type MainHandleCloseHost = {
  surfaces: MainSurfaces['started']
  /** The handle's live terminal, when it names one. */
  livePty: () => { ptyId: string; worktreeId: string } | null
  /** The handle's pane in the runtime graph; throws as a stale handle does. */
  liveLeaf: () => { worktreeId: string; tabId: string; leafId: string; ptyId: string | null }
  applyLayoutCommand: MainLayoutCloseHost['applyLayoutCommand']
  /** The tab's dormant SSH relay session, which a tab close also ends. */
  remoteSessionIdOf: (worktreeId: string, tabId: string) => string | undefined
  /** Whether its host certified the terminal exited; lost contact is not that. */
  exited: (ptyId: string) => boolean
  connectedPtys: () => { ptyId: string; spawnPaneKey?: string | null }[]
  /** This machine's live terminals, asked afresh; null when it did not answer. */
  readInventory: () => Promise<ReadonlySet<string> | null>
  controllerHasPty: (ptyId: string) => boolean
  stop: MainLayoutCloseHost['stop']
  whileClosing: MainLayoutCloseHost['whileClosing']
  describe: (
    handle: string,
    tabId: string,
    ptyId: string | null,
    stop: ExplicitCloseStop
  ) => RuntimeTerminalClose
}

/** The stop reason of a close `stillWanted` vetoed at its layout commit; the pane and PTY stay. */
export const CLOSE_NO_LONGER_WANTED = 'close_no_longer_wanted'

/** Reads starts in flight and connected terminals, bound by main's layout or yet to be. */
function activePanesOf(
  host: MainHandleCloseHost,
  surfaces: MainSurfacePublisher,
  tabId: string
): Map<string, 'starting' | 'connected'> {
  const active = new Map<string, 'starting' | 'connected'>()
  const connected = host.connectedPtys().filter(({ ptyId }) => !host.exited(ptyId))
  for (const { leafId, ptyId } of surfaces.panesOfTab(tabId)) {
    if (connected.some((pty) => pty.ptyId === ptyId)) {
      active.set(leafId, 'connected')
    } else if (surfaces.paneOf(tabId, leafId)?.starting) {
      active.set(leafId, 'starting')
    }
  }
  for (const { ptyId, spawnPaneKey } of connected) {
    const pane = parsePaneKey(spawnPaneKey ?? '')
    if (pane?.tabId === tabId && surfaces.findPaneForPty(ptyId) === null) {
      active.set(pane.leafId, 'connected')
    }
  }
  return active
}

/** Close the handle's pane or whole/last-pane tab in main layout; null falls back for unowned workspaces or paneless pane closes. */
export async function closeMainOwnedPaneByHandle(
  host: MainHandleCloseHost,
  handle: string,
  wholeTab: boolean,
  stillWanted?: () => boolean
): Promise<RuntimeTerminalClose | null> {
  const { surfaces } = host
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
            activePanes: (tabId) => activePanesOf(host, surfaces, tabId),
            readAbsent: async (ptyIds) => {
              const inventoryLivePtyIds = await host.readInventory()
              return new Set(
                ptyIds.filter((ptyId) =>
                  provenAbsent(ptyId, {
                    inventoryLivePtyIds,
                    controllerHasPty: host.controllerHasPty
                  })
                )
              )
            }
          },
          stop: host.stop,
          whileClosing: host.whileClosing
        },
        {
          worktreeId: target.worktreeId,
          tabId: pane.tabId,
          leafId: pane.leafId,
          wholeTab,
          addressedPtyId: target.ptyId,
          stopEnded: true,
          recordClose: 'user',
          ...(stillWanted ? { stillWanted } : {})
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
  if (close.outcome === 'kept') {
    return {
      handle,
      tabId: pane.tabId,
      ptyKilled: false,
      ptyStopVerdict: 'live',
      ptyStopReason: CLOSE_NO_LONGER_WANTED
    }
  }
  return wholeTab
    ? { handle, tabId: pane.tabId, closeMode: 'tab', ptyKilled: false }
    : host.describe(handle, pane.tabId, target.ptyId, close.addressedStop)
}
