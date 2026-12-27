import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import {
  getFitOverrideForPty,
  onOverrideChange,
  type OverrideChangeEvent
} from '@/lib/pane-manager/terminal-fit/mobile-fit-overrides'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { HiddenRestoreProgress, PaneSessionBase } from '../pane-session-field-groups'
import { isPassiveTerminalInputReport } from '../../input/terminal-passive-input-report'
import { lastKnownMode2031ByPtyId } from '../../emulation/terminal-mode-2031-replies'

type PaneViewportClaimSession = PaneSessionBase &
  HiddenRestoreProgress &
  Pick<ConnectPanePtySession, 'catchUpMode2031'>

/** Takes a shared remote terminal's grid back from another client when this pane is shown or used. */
export class PaneViewportClaim {
  // Showing the pane earns a claim, which stays pending until the runtime confirms desktop-fit.
  private pending = false
  private armedPtyId: string | null = null
  private resizingTerminal = false
  private readonly unsubscribeFitOverride: () => void

  constructor(private readonly session: PaneViewportClaimSession) {
    this.unsubscribeFitOverride = onOverrideChange((event) => this.followFitOverride(event))
  }

  /** The claim sends this grid itself, so xterm's own resize event must not. */
  get isResizingTerminal(): boolean {
    return this.resizingTerminal
  }

  resizeTerminal(cols: number, rows: number): void {
    this.resizingTerminal = true
    try {
      this.session.pane.terminal.resize(cols, rows)
    } finally {
      this.resizingTerminal = false
    }
  }

  claimForUserActivity(input?: string): void {
    const { pane, transport } = this.session
    const currentPtyId = transport.getPtyId()
    if (!currentPtyId || getFitOverrideForPty(currentPtyId)?.mode !== 'remote-desktop-fit') {
      return
    }
    // Focus reports after SIGWINCH are not ownership claims; otherwise different-grid mirrors steal the viewport forever (#26469).
    if (input !== undefined && isPassiveTerminalInputReport(input)) {
      return
    }
    let proposed: { cols: number; rows: number } | undefined
    try {
      proposed = pane.fitAddon.proposeDimensions()
    } catch {
      proposed = undefined
    }
    const cols = proposed?.cols ?? pane.terminal.cols
    const rows = proposed?.rows ?? pane.terminal.rows
    if (cols > 0 && rows > 0) {
      // Keep parked until runtime confirms desktop-fit; queued claims must remain retryable after transient failure.
      transport.claimViewport?.(cols, rows)
    }
  }

  claimPending(): void {
    if (
      !this.pending ||
      !this.session.deps.isVisibleRef.current ||
      typeof document === 'undefined' ||
      document.visibilityState === 'hidden' ||
      typeof document.hasFocus !== 'function' ||
      !document.hasFocus()
    ) {
      return
    }
    this.claimForUserActivity()
  }

  armOnReveal(): void {
    const ptyId = this.session.transport.getPtyId()
    if (!ptyId || !isRemoteRuntimePtyId(ptyId)) {
      this.clear()
      return
    }
    if (
      this.armedPtyId !== ptyId ||
      this.pending ||
      getFitOverrideForPty(ptyId)?.mode === 'remote-desktop-fit'
    ) {
      this.arm(ptyId)
    }
  }

  /** Arms a visible pane for a PTY it has not claimed yet; a later change of owner does not arm it again. */
  armOncePerPty(ptyId: string): void {
    if (
      this.session.deps.isVisibleRef.current &&
      isRemoteRuntimePtyId(ptyId) &&
      this.armedPtyId !== ptyId
    ) {
      this.arm(ptyId)
    }
  }

  dropPending(): void {
    this.pending = false
  }

  clear(): void {
    this.armedPtyId = null
    this.pending = false
  }

  dispose(): void {
    this.unsubscribeFitOverride()
  }

  private arm(ptyId: string): void {
    this.armedPtyId = ptyId
    this.pending = true
  }

  private followFitOverride(event: OverrideChangeEvent): void {
    const { session } = this
    if (event.ptyId !== session.transport.getPtyId()) {
      return
    }
    if (event.mode === 'desktop-fit') {
      session.catchUpMode2031()
    } else {
      // The holder may have reported its own appearance; re-send ours once on release.
      session.deps.paneLastThemeModeRef.current.delete(session.pane.id)
      lastKnownMode2031ByPtyId.delete(event.ptyId)
    }
    this.repaintAfterHoldResize(event)
    if (!isRemoteRuntimePtyId(event.ptyId)) {
      return
    }
    if (event.mode === 'desktop-fit') {
      this.armedPtyId = event.ptyId
      this.pending = false
      return
    }
    if (event.mode === 'remote-desktop-fit') {
      this.armOncePerPty(event.ptyId)
      this.claimPending()
    }
  }

  private repaintAfterHoldResize(event: OverrideChangeEvent): void {
    const { session } = this
    const { cols, rows } = session.pane.terminal
    // A desktop fit without a prior hold only confirms this window's own resize.
    const holdChanged = event.mode !== 'desktop-fit' || event.priorCols !== null
    if (!holdChanged || (cols === event.cols && rows === event.rows)) {
      return
    }
    // The PTY resized first, so output for the new grid may already be wrapped at the old one.
    const restoreWasInFlight = session.hiddenRestore.inFlight !== null
    session.markHiddenOutputRestoreNeeded()
    if (restoreWasInFlight) {
      session.hiddenRestore.requireFreshSnapshot()
    }
  }
}
