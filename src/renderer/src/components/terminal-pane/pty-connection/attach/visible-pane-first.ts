import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

export type VisiblePaneFirst = {
  visiblePaneWait?: 'waiting' | 'over'
}

type VisiblePaneFirstSession = PaneSessionBase &
  VisiblePaneFirst &
  Pick<ConnectPanePtySession, 'waitTeardowns' | 'pendingReplacedPtyId' | 'paneStartup'>

const PAINT_WAIT_MS = 1_000
// Spreads the hidden restores out so typing in the visible terminal stays smooth.
const HIDDEN_CONNECT_GAP_MS = 16

const unpaintedVisiblePanes = new Set<object>()
const waitingHiddenPanes = new Map<VisiblePaneFirstSession, () => void>()
let drainTimer: ReturnType<typeof setTimeout> | null = null

/** A mounting pane on screen holds back hidden ones until it shows its first text. */
export function announceVisiblePane(session: VisiblePaneFirstSession): void {
  if (!session.deps.isVisibleRef.current) {
    return
  }
  const release = (): void => {
    if (unpaintedVisiblePanes.delete(session)) {
      clearTimeout(timer)
      parsed.dispose()
      drainHiddenPanes()
    }
  }
  const parsed = session.pane.terminal.onWriteParsed(() => {
    requestAnimationFrame(() => setTimeout(release, 0))
  })
  const timer = setTimeout(release, PAINT_WAIT_MS)
  unpaintedVisiblePanes.add(session)
  session.waitTeardowns.push(release)
}

/** Holds a hidden pane's connect while a visible one still restores; true while it waits. */
export function waitsForVisiblePane(
  session: VisiblePaneFirstSession,
  connect: () => void
): boolean {
  if (
    session.visiblePaneWait === 'over' ||
    session.deps.isVisibleRef.current ||
    session.paneStartup ||
    session.pendingReplacedPtyId ||
    (unpaintedVisiblePanes.size === 0 && waitingHiddenPanes.size === 0)
  ) {
    waitingHiddenPanes.delete(session)
    return false
  }
  if (session.visiblePaneWait !== 'waiting') {
    session.visiblePaneWait = 'waiting'
    waitingHiddenPanes.set(session, connect)
    session.waitTeardowns.push(() => waitingHiddenPanes.delete(session))
  }
  return true
}

/** The user opened a pane that still waits for another one: it connects now. */
export function connectOpenedPane(session: VisiblePaneFirstSession): void {
  if (session.deps.isVisibleRef.current) {
    waitingHiddenPanes.get(session)?.()
  }
}

function drainHiddenPanes(): void {
  if (drainTimer !== null || unpaintedVisiblePanes.size > 0) {
    return
  }
  const [next] = waitingHiddenPanes
  if (!next) {
    return
  }
  const [session, connect] = next
  waitingHiddenPanes.delete(session)
  session.visiblePaneWait = 'over'
  drainTimer = setTimeout(() => {
    drainTimer = null
    drainHiddenPanes()
  }, HIDDEN_CONNECT_GAP_MS)
  connect()
}
