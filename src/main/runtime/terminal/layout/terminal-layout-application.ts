import { OrcaRuntimeWithPickMostRecentActor } from './terminal-layout-queue'
import type { ApplyLayoutResult, PtyLayoutState, PtyLayoutTarget } from './terminal-layout-state'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WindowLayoutCommand } from './runtime-layout-apply'
import { PaneGridRecorder } from './pane-grid-recording'

export abstract class OrcaRuntimeWithApplyLayout extends OrcaRuntimeWithPickMostRecentActor {
  protected abstract suppressResizesForMs(ms: number): void
  abstract applyLayoutCommand(command: WindowLayoutCommand): Promise<LayoutApplyReply>
  private paneGrids: PaneGridRecorder | null = null

  /** Layout-owner build: remembers a resized terminal's grid on the pane showing it. */
  protected notePaneGrid(ptyId: string, cols: number, rows: number): void {
    this.paneGridRecorder()?.record(ptyId, { cols, rows })
  }

  /** Layout-owner build: a terminal that never resizes still restarts at the grid it started at. */
  notePaneStartGrid(ptyId: string, grid: { cols: number; rows: number }, keepSaved: boolean): void {
    this.paneGridRecorder()?.recordStart(ptyId, grid, keepSaved)
  }

  /** Runs on terminal exit; an exited id may come back for a new start. */
  protected override dropLayoutQueue(ptyId: string): void {
    super.dropLayoutQueue(ptyId)
    this.paneGrids?.forget(ptyId)
  }

  private paneGridRecorder(): PaneGridRecorder | null {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return null
    }
    this.paneGrids ??= new PaneGridRecorder({
      sessions: () =>
        (this.store?.getAllWorkspaceSessionPartitionIds?.() ?? []).flatMap((hostId) => {
          const session = this.store?.getWorkspaceSession?.(hostId)
          return session ? [session] : []
        }),
      apply: (command) => this.applyLayoutCommand(command)
    })
    return this.paneGrids
  }

  /** Layout-owner build: writes each grid still waiting out its burst; null when none waits. */
  flushPaneGrids(): Promise<void> | null {
    return this.paneGrids?.flush() ?? null
  }
  protected abstract notifyTerminalResize(
    ptyId: string,
    event: {
      cols: number
      rows: number
      displayMode: string
      reason: string
      seq?: number
    }
  ): void

  protected async applyLayout(ptyId: string, target: PtyLayoutTarget): Promise<ApplyLayoutResult> {
    // Why: re-check pty-exit at the head of the slot — the queue may have
    // accepted this target before onPtyExit ran.
    if (!this.layouts.has(ptyId) && !this.isFreshSubscribe(ptyId)) {
      return { ok: false, reason: 'pty-exited' }
    }

    const prev = this.layouts.get(ptyId) ?? null
    const seq = (prev?.seq ?? 0) + 1
    const next: PtyLayoutState = { ...target, seq, appliedAt: Date.now() }

    const currentSize = this.getTerminalSize(ptyId)
    const dimsChanged = currentSize?.cols !== target.cols || currentSize?.rows !== target.rows
    const modeChanged = (prev?.kind ?? 'desktop') !== target.kind

    const prevFitOverride = this.terminalFitOverrides.get(ptyId) ?? null

    // Tentative writes — the resize is the point of no return.
    this.layouts.set(ptyId, next)
    if (target.kind === 'phone') {
      // Take cols and rows from one subscriber baseline atomically.
      const baseline = (() => {
        const inner = this.mobileSubscribers.get(ptyId)
        if (!inner) {
          return null
        }
        return this.pickEarliestRestoreTarget(inner)
      })()
      this.terminalFitOverrides.set(ptyId, {
        mode: 'mobile-fit',
        cols: target.cols,
        rows: target.rows,
        previousCols: baseline?.previousCols ?? null,
        previousRows: baseline?.previousRows ?? null,
        updatedAt: next.appliedAt,
        clientId: target.ownerClientId
      })
    } else {
      this.terminalFitOverrides.delete(ptyId)
    }

    if (dimsChanged) {
      let ok = false
      try {
        const r = this.ptyController?.resize?.(ptyId, target.cols, target.rows)
        ok = r ?? true
      } catch (err) {
        console.error('[layout] ptyController.resize threw', { ptyId, err })
        ok = false
      }
      if (!ok) {
        // Roll back to pre-call snapshot. seq is NOT bumped on the wire
        // because we never emit below.
        if (prev) {
          this.layouts.set(ptyId, prev)
        } else {
          this.layouts.delete(ptyId)
        }
        if (prevFitOverride) {
          this.terminalFitOverrides.set(ptyId, prevFitOverride)
        } else {
          this.terminalFitOverrides.delete(ptyId)
        }
        return { ok: false, reason: 'resize-failed' }
      }
      this.resizeHeadlessTerminal(ptyId, target.cols, target.rows)
      this.notePaneGrid(ptyId, target.cols, target.rows)
    }

    // Publish remote-desktop ownership even at equal geometry; also notify on override changes to repair inconsistent held banners (#7588).
    const overrideChanged = (prevFitOverride != null) !== (target.kind === 'phone')
    if (target.kind === 'remote-desktop' || modeChanged || overrideChanged) {
      // Arm cascade suppression before desktop-fit notifications can provoke collateral renderer resizes.
      // Only the window hears of, and remeasures on, a fit of a terminal it shows.
      const windowShows = this.isOwnerPtyId(ptyId)
      if (target.kind === 'desktop') {
        this.lastRendererSizes.delete(ptyId)
        if (windowShows) {
          this.suppressResizesForMs(500)
        }
      }
      if (windowShows) {
        this.notifier?.terminalFitOverrideChanged(
          ptyId,
          target.kind === 'phone'
            ? 'mobile-fit'
            : target.kind === 'remote-desktop'
              ? 'remote-desktop-fit'
              : 'desktop-fit',
          target.cols,
          target.rows
        )
      }
      this.notifyFitOverrideListeners(
        ptyId,
        target.kind === 'phone'
          ? 'mobile-fit'
          : target.kind === 'remote-desktop'
            ? 'remote-desktop-fit'
            : 'desktop-fit',
        target.cols,
        target.rows
      )
    }

    // Mobile-facing event always fires (phone clients need to re-fit on
    // every dim change, not just mode flips).
    this.notifyTerminalResize(ptyId, {
      cols: target.cols,
      rows: target.rows,
      displayMode: target.kind === 'phone' ? 'phone' : 'desktop',
      reason: 'apply-layout',
      seq
    })

    return { ok: true, state: next }
  }

  setMobileDisplayMode(ptyId: string, mode: 'auto' | 'desktop'): void {
    if (mode === 'auto') {
      this.desktopRestoreEpochByPty.delete(ptyId)
    }
    if (mode === this.getDefaultMobileDisplayMode(ptyId)) {
      this.mobileDisplayModes.delete(ptyId)
    } else {
      this.mobileDisplayModes.set(ptyId, mode)
    }
  }

  // Pin desktop mode across passive mobile resubscribes without downgrading an explicit mobile desktop pin (#28487).
  protected holdMobileDisplayModeForDesktopRestore(ptyId: string, trackEpoch = true): number {
    const epoch = ++this.nextDesktopRestoreEpoch
    if (trackEpoch) {
      this.desktopRestoreEpochByPty.set(ptyId, epoch)
    } else {
      this.desktopRestoreEpochByPty.delete(ptyId)
    }
    if (this.getDefaultMobileDisplayMode(ptyId) === 'desktop') {
      this.mobileDisplayModes.delete(ptyId)
      return epoch
    }
    if (this.mobileDisplayModes.get(ptyId) !== 'desktop') {
      this.mobileDisplayModes.set(ptyId, 'desktop-restore-hold')
    }
    return epoch
  }

  protected completeDesktopRestoreReclaim(ptyId: string, epoch: number): boolean {
    if (this.desktopRestoreEpochByPty.get(ptyId) !== epoch) {
      return false
    }
    this.desktopRestoreEpochByPty.delete(ptyId)
    return true
  }

  protected clearDesktopRestoreHoldForExplicitMobileOpen(ptyId: string): void {
    if (this.mobileDisplayModes.get(ptyId) !== 'desktop-restore-hold') {
      return
    }
    this.mobileDisplayModes.delete(ptyId)
    this.desktopRestoreEpochByPty.delete(ptyId)
  }

  getMobileDisplayMode(ptyId: string): 'auto' | 'desktop' {
    const stored = this.mobileDisplayModes.get(ptyId)
    if (stored === 'desktop-restore-hold') {
      return 'desktop'
    }
    return stored ?? this.getDefaultMobileDisplayMode(ptyId)
  }

  // Why: a headless runtime (orca serve, orcad) serves several clients at once, so a phone that
  // only views a terminal must not shrink it for all of them. Phone input or an explicit
  // phone-mode request still claims the size. servesHeadlessGraph is fixed for the process, so
  // a desktop host keeps fitting phones on open and no PTY's mode flips mid-session. A PTY the window
  // does not show (a teammate's own) is served as a headless host serves it; its holder never changes.
  protected getDefaultMobileDisplayMode(ptyId: string): 'auto' | 'desktop' {
    return this.servesHeadlessGraph || this.isTeammatePtyId(ptyId) ? 'desktop' : 'auto'
  }

  // A phone opening a terminal no phone is on (or holding at phone size) starts passive again.
  // Phones still present or in their leave grace keep the earlier claim, as before.
  protected resetMobileDisplayModeForFreshViewer(ptyId: string): void {
    if (
      this.getDefaultMobileDisplayMode(ptyId) === 'desktop' &&
      !this.mobileSubscribers.get(ptyId)?.size &&
      !this.pendingSoftLeavers.has(ptyId) &&
      !this.terminalFitOverrides.has(ptyId)
    ) {
      this.mobileDisplayModes.delete(ptyId)
    }
  }

  isMobileSubscriberActive(ptyId: string): boolean {
    const inner = this.mobileSubscribers.get(ptyId)
    return inner !== undefined && inner.size > 0
  }

  // Late-bind a measured viewport before applying mode; initial WebView subscriptions can arrive unmeasured.
  updateMobileSubscriberViewport(
    ptyId: string,
    clientId: string,
    viewport: { cols: number; rows: number }
  ): void {
    const inner = this.mobileSubscribers.get(ptyId)
    const record = inner?.get(clientId)
    if (!record) {
      return
    }
    record.viewport = viewport
  }
}
