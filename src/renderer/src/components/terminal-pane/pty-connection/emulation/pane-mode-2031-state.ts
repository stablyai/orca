import { useAppStore } from '@/store/index'
import { getSystemPrefersDark } from '@/lib/terminal/appearance/terminal-theme'
import { getFitOverrideForPty } from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import {
  resolveTerminalColorSchemeMode,
  scanMode2031ReplyDecision,
  INITIAL_MODE_2031_REPLY_SCAN_STATE,
  type TerminalColorSchemeMode
} from '../../../../../../shared/terminal/protocol/queries/terminal-color-scheme-protocol'
import {
  lastKnownMode2031ByPtyId,
  maybePushMode2031Flip
} from '../../emulation/terminal-mode-2031-replies'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'

export type PaneMode2031State = {
  observeLiveMode2031Chunk: (data: string) => void
  clearPaneMode2031State: () => void
  handleHiddenMode2031SubscribeFact: () => void
  restoreMode2031Subscription: () => void
  catchUpMode2031: () => void
  handleHiddenMode2031UnsubscribeFact: () => void
}

function notePtyMode2031(session: PaneSessionBase, mode: TerminalColorSchemeMode | null): void {
  const ptyId = session.transport.getPtyId()
  if (!ptyId) {
    return
  }
  if (mode) {
    lastKnownMode2031ByPtyId.set(ptyId, mode)
  } else {
    lastKnownMode2031ByPtyId.delete(ptyId)
  }
}

type LivePaneMode2031ObservationSession = PaneMode2031ResetSession &
  PaneMode2031State &
  Pick<ConnectPanePtySession, 'isHiddenDeliveryGateManagedPty'>

export function bindLivePaneMode2031Observation(session: LivePaneMode2031ObservationSession): void {
  // DECSET 2031 subscribes silently; late replies paint junk after fish withdraws it (#9993). Scan raw chunks because xterm batching hides per-chunk subscription state.
  session.observeLiveMode2031Chunk = function (data: string): void {
    // Gate-managed PTYs never see these bytes; main's '2031-subscribe' fact records them.
    if (session.isHiddenDeliveryGateManagedPty(session.transport.getPtyId())) {
      return
    }
    const result = scanMode2031ReplyDecision(session.mode2031ReplyScanState, data)
    session.mode2031ReplyScanState = result.state
    if (result.decision === 'unsubscribed') {
      session.deps.paneMode2031Ref.current.delete(session.pane.id)
      session.deps.paneLastThemeModeRef.current.delete(session.pane.id)
      notePtyMode2031(session, null)
    }
    // A repeated DECSET must not overwrite a report still owed after a hold or outage.
    if (
      result.decision !== 'subscribed' ||
      session.deps.paneMode2031Ref.current.get(session.pane.id)
    ) {
      return
    }
    const mode = resolveTerminalColorSchemeMode(
      useAppStore.getState().settings,
      getSystemPrefersDark()
    )
    // Seed the current mode so unrelated appearance reapply cannot masquerade as a theme flip.
    session.deps.paneMode2031Ref.current.set(session.pane.id, true)
    session.deps.paneLastThemeModeRef.current.set(session.pane.id, mode)
    notePtyMode2031(session, mode)
  }
}

type PaneMode2031ResetSession = PaneSessionBase &
  Pick<
    ConnectPanePtySession,
    'clearPaneMode2031State' | 'mode2031ReplyScanState' | 'terminalCapabilityRepliesDisposable'
  >

export function bindPaneMode2031Reset(session: PaneMode2031ResetSession): void {
  session.clearPaneMode2031State = function (): void {
    session.deps.paneMode2031Ref.current.delete(session.pane.id)
    session.deps.paneLastThemeModeRef.current.delete(session.pane.id)
    // Drop partial CSI tails on PTY replacement so unrelated streams cannot form a fabricated sequence.
    session.mode2031ReplyScanState = INITIAL_MODE_2031_REPLY_SCAN_STATE
    session.terminalCapabilityRepliesDisposable.setMode2031Subscribed(false)
  }
}

export function bindHiddenPaneMode2031Facts(
  session: LivePaneMode2031ObservationSession &
    Pick<ConnectPanePtySession, 'remoteOutputGatedPtyId'>
): void {
  // Gated panes see no subscription bytes; record the fact for later theme flips without replying to subscribe (#9993).
  session.handleHiddenMode2031SubscribeFact = (): void => {
    const ptyId = session.transport.getPtyId()
    if (
      session.disposed ||
      (!session.isHiddenDeliveryGateManagedPty(ptyId) && session.remoteOutputGatedPtyId !== ptyId)
    ) {
      return
    }
    const mode = resolveTerminalColorSchemeMode(
      useAppStore.getState().settings,
      getSystemPrefersDark()
    )
    if (!session.deps.paneMode2031Ref.current.get(session.pane.id)) {
      notePtyMode2031(session, mode)
    }
    session.deps.recordPaneMode2031Subscription?.(session.pane.id, mode)
    session.terminalCapabilityRepliesDisposable.setMode2031Subscribed(true)
  }
  // The program subscribed before this pane; report only a switch this window knows it missed.
  session.restoreMode2031Subscription = (): void => {
    if (session.disposed || session.deps.paneMode2031Ref.current.get(session.pane.id)) {
      return
    }
    const ptyId = session.transport.getPtyId() ?? ''
    // A viewer holding the grid may report its own mode, so none is known until release.
    const known = getFitOverrideForPty(ptyId)
      ? null
      : (lastKnownMode2031ByPtyId.get(ptyId) ??
        resolveTerminalColorSchemeMode(useAppStore.getState().settings, getSystemPrefersDark()))
    session.deps.paneMode2031Ref.current.set(session.pane.id, true)
    if (known) {
      session.deps.paneLastThemeModeRef.current.set(session.pane.id, known)
    }
    notePtyMode2031(session, known)
    session.terminalCapabilityRepliesDisposable.setMode2031Subscribed(true)
    session.catchUpMode2031()
  }
  // Report a mode change skipped while the stream was down or another viewer held the grid (#10913).
  session.catchUpMode2031 = (): void => {
    maybePushMode2031Flip(
      session.pane.id,
      resolveTerminalColorSchemeMode(useAppStore.getState().settings, getSystemPrefersDark()),
      session.transport,
      session.deps.paneMode2031Ref.current,
      session.deps.paneLastThemeModeRef.current
    )
  }
  // Only facts retire gated subscriptions; missing withdrawal bytes would otherwise send theme replies to the replacement shell (#9993).
  session.handleHiddenMode2031UnsubscribeFact = (): void => {
    const ptyId = session.transport.getPtyId()
    if (
      session.disposed ||
      (!session.isHiddenDeliveryGateManagedPty(ptyId) && session.remoteOutputGatedPtyId !== ptyId)
    ) {
      return
    }
    session.deps.paneMode2031Ref.current.delete(session.pane.id)
    session.deps.paneLastThemeModeRef.current.delete(session.pane.id)
    notePtyMode2031(session, null)
    session.terminalCapabilityRepliesDisposable.setMode2031Subscribed(false)
  }
}
