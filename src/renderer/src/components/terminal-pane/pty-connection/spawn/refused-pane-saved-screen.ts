import { replayIntoTerminal } from '@/lib/pane-manager/terminal-replay/replay-guard'
import { useAppStore } from '@/store/index'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { isTerminalBlank } from '../output/fresh-spawn-follow-reset'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { resolveTerminalTabId } from '../terminal-tab-id'

const CLEAR_SAVED_SCREEN = '\x1b[0m\x1b[2J\x1b[3J\x1b[H'
// Sessions whose saved text was asked for; `written` once it is in the pane.
const shown = new WeakMap<object, { written: boolean }>()

export type SavedScreenSession = PaneSessionBase &
  Pick<ConnectPanePtySession, 'runtimeEnvironmentId' | 'transportStreamGeneration'>

// A refused pane never connected, so the session's own replay writer isn't bound yet.
function writeSavedScreen(session: SavedScreenSession, data: string): void {
  replayIntoTerminal(session.pane, session.deps.replayingPanesRef, data, {
    shouldReleaseRenderPause: () => session.deps.isVisibleRef.current
  })
}

/** Shows a refused WSL pane's saved text (project offline, distro stopped); read-only, starts nothing. */
export async function paintRefusedPaneSavedScreen(session: SavedScreenSession): Promise<void> {
  if (session.runtimeEnvironmentId || shown.has(session)) {
    return
  }
  const state = useAppStore.getState()
  const tabId = resolveTerminalTabId(state, session.deps.tabId)
  const ptyId = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[session.pane.leafId]
  if (!ptyId) {
    return
  }
  const paint = { written: false }
  shown.set(session, paint)
  const generation = session.transportStreamGeneration
  const screen = await window.api.pty.readNewerDaemonHeldScreen(ptyId).catch(() => null)
  if (
    screen &&
    shown.get(session) === paint &&
    !session.disposed &&
    generation === session.transportStreamGeneration &&
    // A pane that already shows text keeps it, or the text would be there twice.
    isTerminalBlank(session.pane.terminal)
  ) {
    paint.written = true
    writeSavedScreen(session, screen.scrollback)
  }
}

/** The terminal started after all: its own restore paints the same text. */
export function clearRefusedPaneSavedScreen(session: SavedScreenSession): void {
  const written = shown.get(session)?.written
  shown.delete(session)
  if (written && !session.disposed) {
    writeSavedScreen(session, CLEAR_SAVED_SCREEN)
  }
}
