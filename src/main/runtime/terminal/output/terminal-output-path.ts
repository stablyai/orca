import type { ApplyLayoutResult, PtyLayoutTarget } from '../layout/terminal-layout-state'
import type { RuntimeTerminalDriverState } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeWithGetOrchestrationDispatchAuthority } from './terminal-orchestration-authority'
import { MobileDisplayModes } from '../layout/mobile-display-modes'
import { clampTerminalViewport } from '../../../../shared/terminal/viewport/terminal-viewport'

export abstract class OrcaRuntimeWithHasRecentTerminalOutputPath extends OrcaRuntimeWithGetOrchestrationDispatchAuthority {
  // A phone must not shrink a terminal it only views where several clients share it: a headless
  // host's (fixed for the process, so no PTY's mode flips) or a teammate's own. Input or a fit claims it.
  protected readonly mobileDisplayModes = new MobileDisplayModes({
    defaultsToDesktop: (ptyId) => this.servesHeadlessGraph || this.isTeammatePtyId(ptyId),
    isPhonePresent: (ptyId) =>
      !!this.mobileSubscribers.get(ptyId)?.size ||
      this.pendingSoftLeavers.has(ptyId) ||
      this.terminalFitOverrides.has(ptyId)
  })

  protected abstract enqueueLayout(
    ptyId: string,
    target: PtyLayoutTarget,
    modeChoice?: symbol
  ): Promise<ApplyLayoutResult>
  abstract mobileTookFloor(
    ptyId: string,
    clientId: string,
    previousFloor?: RuntimeTerminalDriverState,
    isCurrent?: () => boolean
  ): Promise<void>
  protected abstract resolveDesktopRestoreTarget(ptyId: string): { cols: number; rows: number }

  // ─── Mobile Fit Override Management ─────────────────────────

  // Why: legacy mobile RPC entrypoint. After the state-machine rewrite this
  // is a thin shim that computes a `PtyLayoutTarget` and routes through
  // `enqueueLayout`. Keeps the same observable return shape so older mobile
  // builds continue to work.
  async resizeForClient(
    ptyId: string,
    mode: 'mobile-fit' | 'restore',
    clientId: string,
    cols?: number,
    rows?: number
  ): Promise<{
    cols: number
    rows: number
    previousCols: number | null
    previousRows: number | null
    mode: 'mobile-fit' | 'desktop-fit'
  }> {
    if (mode === 'mobile-fit') {
      if (cols == null || rows == null || !Number.isFinite(cols) || !Number.isFinite(rows)) {
        throw new Error('invalid_dimensions')
      }
      const { cols: clampedCols, rows: clampedRows } = clampTerminalViewport(cols, rows)

      const modeChoice = this.mobileDisplayModes.holdChoice(ptyId)

      const currentSize = this.getTerminalSize(ptyId)
      const existing = this.terminalFitOverrides.get(ptyId)
      // Capture baseline cols/rows for the return value (existing override's
      // baseline wins over current size to preserve original desktop dims
      // across multiple re-fits).
      const previousCols = existing?.previousCols ?? currentSize?.cols ?? null
      const previousRows = existing?.previousRows ?? currentSize?.rows ?? null

      // Why: legacy resizeForClient callers bypass handleMobileSubscribe, so
      // mobileSubscribers stays empty and resolveDesktopRestoreTarget's step-1
      // (per-subscriber baseline) never matches. Stash the pre-fit PTY size
      // into lastRendererSizes so restore lands on step 2 (renderer geometry)
      // instead of step 3 (current phone-fit dims = no-op restore).
      if (currentSize && !existing) {
        this.lastRendererSizes.set(ptyId, {
          cols: currentSize.cols,
          rows: currentSize.rows
        })
      }

      const releaseFreshLayout = this.freshSubscribeGuard.acquire(ptyId)
      let result: ApplyLayoutResult
      try {
        result = await this.enqueueLayout(
          ptyId,
          { kind: 'phone', cols: clampedCols, rows: clampedRows, ownerClientId: clientId },
          modeChoice
        )
      } finally {
        releaseFreshLayout()
      }
      if (!result.ok) {
        throw new Error('resize_failed')
      }
      if (
        this.layouts.get(ptyId) !== result.state ||
        this.mobileDisplayModes.currentChoice(ptyId) !== modeChoice
      ) {
        return {
          cols: result.state.cols,
          rows: result.state.rows,
          previousCols,
          previousRows,
          mode: 'mobile-fit'
        }
      }

      this.terminalDrivers.cancelDesktopReclaim(ptyId)
      const pendingRestore = this.pendingRestoreTimers.get(ptyId)
      if (pendingRestore) {
        clearTimeout(pendingRestore.timer)
        this.pendingRestoreTimers.delete(ptyId)
      }

      if (this.mobileDisplayModes.isPinnedToDesktop(ptyId)) {
        this.mobileDisplayModes.commit(ptyId, 'auto')
      }

      const subscriber = this.mobileSubscribers.get(ptyId)?.get(clientId)
      if (subscriber) {
        subscriber.viewport = { cols: result.state.cols, rows: result.state.rows }
        subscriber.wasResizedToPhone = true
        subscriber.previousCols ??= previousCols
        subscriber.previousRows ??= previousRows
      }

      // Why: mobile-fit via resizeForClient is a deliberate mobile action;
      // the actor takes the floor (updates lastActedAt; mode-flip case is
      // already handled by enqueueLayout above).
      await this.mobileTookFloor(ptyId, clientId)

      return {
        cols: result.state.cols,
        rows: result.state.rows,
        previousCols,
        previousRows,
        mode: 'mobile-fit'
      }
    }

    // restore mode
    const override = this.terminalFitOverrides.get(ptyId)
    if (!override) {
      throw new Error('no_active_override')
    }
    // Only the owning client can restore — prevents one phone from undoing
    // another phone's active fit.
    if (override.clientId !== clientId) {
      throw new Error('not_override_owner')
    }

    const restore = this.resolveDesktopRestoreTarget(ptyId)
    const result = await this.enqueueLayout(ptyId, {
      kind: 'desktop',
      cols: restore.cols,
      rows: restore.rows
    })
    if (!result.ok) {
      throw new Error('resize_failed')
    }

    // Why: legacy mobile clients on the resizeForClient path also need a
    // fit-override-listener notification (the renderer-side terminalFitOverrideChanged
    // is already emitted by applyLayout's mode-flip path).
    this.notifyFitOverrideListeners(ptyId, 'desktop-fit', restore.cols, restore.rows)

    return {
      cols: restore.cols,
      rows: restore.rows,
      previousCols: null,
      previousRows: null,
      mode: 'desktop-fit'
    }
  }

  getTerminalFitOverride(ptyId: string) {
    return this.terminalFitOverrides.get(ptyId) ?? null
  }

  /** The window's hydration reads: only terminals it shows. */
  getAllTerminalFitOverrides(): Map<
    string,
    { mode: 'mobile-fit' | 'remote-desktop-fit'; cols: number; rows: number }
  > {
    const result = new Map<
      string,
      { mode: 'mobile-fit' | 'remote-desktop-fit'; cols: number; rows: number }
    >()
    for (const [ptyId, override] of this.terminalFitOverrides) {
      if (!this.isOwnerPtyId(ptyId)) {
        continue
      }
      result.set(ptyId, { mode: override.mode, cols: override.cols, rows: override.rows })
    }
    for (const ptyId of this.remoteDesktopFloor.ownerPtyIds()) {
      if (result.has(ptyId) || !this.isOwnerPtyId(ptyId)) {
        continue
      }
      const size = this.getTerminalSize(ptyId)
      if (size) {
        result.set(ptyId, { mode: 'remote-desktop-fit', ...size })
      }
    }
    return result
  }

  getAllTerminalDrivers(): Map<string, RuntimeTerminalDriverState> {
    return new Map([...this.terminalDrivers.getAll()].filter(([ptyId]) => this.isOwnerPtyId(ptyId)))
  }

  getBrowserRemoteViewerPages(): string[] {
    return this.edgeCommands.getBrowserRemoteViewerPages()
  }

  emulatorPortsWatchedBy(device: string): ReadonlySet<number> {
    return this.edgeCommands.emulatorPortsWatchedBy(device)
  }
}
