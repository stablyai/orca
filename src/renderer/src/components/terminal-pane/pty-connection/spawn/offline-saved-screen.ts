import { useAppStore } from '@/store/index'
import { wslBridgeOfflineRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { resolveTerminalTabId } from '../terminal-tab-id'

const CLEAR_SAVED_SCREEN = '\x1b[0m\x1b[2J\x1b[3J\x1b[H'
const painted = new WeakSet<object>()

export type SavedScreenSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    'runtimeEnvironmentId' | 'transportStreamGeneration' | 'writeReplayData'
  >

/** Shows a refused pane's saved text while its WSL project is offline; read-only, starts nothing. */
export async function paintOfflineSavedScreen(
  session: SavedScreenSession,
  reason: string | undefined
): Promise<void> {
  if (session.runtimeEnvironmentId || painted.has(session) || !wslBridgeOfflineRefusal(reason)) {
    return
  }
  const state = useAppStore.getState()
  const tabId = resolveTerminalTabId(state, session.deps.tabId)
  const ptyId = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[session.pane.leafId]
  if (!ptyId) {
    return
  }
  painted.add(session)
  const generation = session.transportStreamGeneration
  const screen = await window.api.pty.readNewerDaemonHeldScreen(ptyId).catch(() => null)
  if (
    screen &&
    painted.has(session) &&
    !session.disposed &&
    generation === session.transportStreamGeneration
  ) {
    session.writeReplayData(screen.scrollback)
  }
}

/** The terminal started after all: its own restore paints the same text. */
export function clearOfflineSavedScreen(session: SavedScreenSession): void {
  if (painted.delete(session) && !session.disposed) {
    session.writeReplayData(CLEAR_SAVED_SCREEN)
  }
}
