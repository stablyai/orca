import type { ApplyLayoutResult } from '../layout/terminal-layout-state'
import type { RuntimeTerminalDriverState } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { OrcaRuntimeWithGetOrchestrationDispatchAuthority } from './terminal-orchestration-authority'
import { MobileDisplayModes } from '../layout/mobile-display-modes'
import { clampTerminalViewport } from '../../../../shared/terminal/viewport/terminal-viewport'

export abstract class OrcaRuntimeWithHasRecentTerminalOutputPath extends OrcaRuntimeWithGetOrchestrationDispatchAuthority {
  // A phone must not shrink a terminal it only views where several clients share it: a headless
  // host's (fixed for the process, so no PTY's mode flips) or a teammate's own. Input or a fit claims it.
  protected readonly mobileDisplayModes = new MobileDisplayModes({
    defaultsToDesktop: (ptyId) => this.graphAuthority.servesHeadless || this.isTeammatePtyId(ptyId),
    isPhonePresent: (ptyId) =>
      this.terminalSizes.phones.isActive(ptyId) ||
      this.terminalSizes.phones.softLeavers.has(ptyId) ||
      this.terminalSizes.records.fitOverrides.has(ptyId)
  })

  // ─── Mobile Fit Override Management ─────────────────────────

  // Why: legacy mobile RPC entrypoint. After the state-machine rewrite this
  // is a thin shim that computes a `PtyLayoutTarget` and routes through
  // `TerminalLayouts.enqueue`. Keeps the same observable return shape so older mobile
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
    const { records, phones, events, layouts, phoneFloor } = this.terminalSizes
    if (mode === 'mobile-fit') {
      if (cols == null || rows == null || !Number.isFinite(cols) || !Number.isFinite(rows)) {
        throw new Error('invalid_dimensions')
      }
      const { cols: clampedCols, rows: clampedRows } = clampTerminalViewport(cols, rows)

      const modeChoice = this.mobileDisplayModes.holdChoice(ptyId)

      const currentSize = this.getTerminalSize(ptyId)
      const existing = records.fitOverrides.get(ptyId)
      // Capture baseline cols/rows for the return value (existing override's
      // baseline wins over current size to preserve original desktop dims
      // across multiple re-fits).
      const previousCols = existing?.previousCols ?? currentSize?.cols ?? null
      const previousRows = existing?.previousRows ?? currentSize?.rows ?? null

      // Why: legacy resizeForClient callers bypass handleMobileSubscribe, so
      // the subscribers stay empty and resolveDesktopRestoreTarget's step-1
      // (per-subscriber baseline) never matches. Stash the pre-fit PTY size
      // into rendererSizes so restore lands on step 2 (renderer geometry)
      // instead of step 3 (current phone-fit dims = no-op restore).
      if (currentSize && !existing) {
        records.rendererSizes.set(ptyId, {
          cols: currentSize.cols,
          rows: currentSize.rows
        })
      }

      const releaseFreshLayout = records.freshLayouts.acquire(ptyId)
      let result: ApplyLayoutResult
      try {
        result = await layouts.enqueue(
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
        records.layouts.get(ptyId) !== result.state ||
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
      phones.cancelRestore(ptyId)

      if (this.mobileDisplayModes.isPinnedToDesktop(ptyId)) {
        this.mobileDisplayModes.commit(ptyId, 'auto')
      }

      const subscriber = phones.subscribers.get(ptyId)?.get(clientId)
      if (subscriber) {
        subscriber.viewport = { cols: result.state.cols, rows: result.state.rows }
        subscriber.wasResizedToPhone = true
        subscriber.previousCols ??= previousCols
        subscriber.previousRows ??= previousRows
      }

      // Why: mobile-fit via resizeForClient is a deliberate mobile action;
      // the actor takes the floor (updates lastActedAt; mode-flip case is
      // already handled by the enqueue above).
      await phoneFloor.takeFloor(ptyId, clientId)

      return {
        cols: result.state.cols,
        rows: result.state.rows,
        previousCols,
        previousRows,
        mode: 'mobile-fit'
      }
    }

    // restore mode
    const override = records.fitOverrides.get(ptyId)
    if (!override) {
      throw new Error('no_active_override')
    }
    // Only the owning client can restore — prevents one phone from undoing
    // another phone's active fit.
    if (override.clientId !== clientId) {
      throw new Error('not_override_owner')
    }

    const restore = layouts.resolveDesktopRestoreTarget(ptyId)
    const result = await layouts.enqueue(ptyId, {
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
    events.notifyFit(ptyId, 'desktop-fit', restore.cols, restore.rows)

    return {
      cols: restore.cols,
      rows: restore.rows,
      previousCols: null,
      previousRows: null,
      mode: 'desktop-fit'
    }
  }

  getTerminalFitOverride(ptyId: string) {
    return this.terminalSizes.records.fitOverrides.get(ptyId) ?? null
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
    for (const [ptyId, override] of this.terminalSizes.records.fitOverrides) {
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
