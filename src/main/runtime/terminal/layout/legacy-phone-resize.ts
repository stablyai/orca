import type { ApplyLayoutResult } from './terminal-layout-state'
import type { MobileDisplayModes } from './mobile-display-modes'
import { clampTerminalViewport } from '#shared/terminal/viewport/terminal-viewport'
import type { TerminalSizeControl } from './terminal-size-control'
import type { RuntimeTerminalDriverController } from '../driver/runtime-terminal-driver-controller'

/** Older phones fit and restore a terminal with one call instead of subscribing to it. */
export class LegacyPhoneResize {
  constructor(
    private readonly sizes: TerminalSizeControl,
    private readonly displayModes: MobileDisplayModes,
    private readonly drivers: RuntimeTerminalDriverController,
    private readonly readSize: (ptyId: string) => { cols: number; rows: number } | null
  ) {}

  // ─── Mobile Fit Override Management ─────────────────────────

  // Why: legacy mobile RPC entrypoint. After the state-machine rewrite this
  // is a thin shim that computes a `PtyLayoutTarget` and routes through
  // `TerminalLayouts.enqueue`. Keeps the same observable return shape so older mobile
  // builds continue to work.
  async resize(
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
    const { records, phones, events, layouts, phoneFloor } = this.sizes
    if (mode === 'mobile-fit') {
      if (cols == null || rows == null || !Number.isFinite(cols) || !Number.isFinite(rows)) {
        throw new Error('invalid_dimensions')
      }
      const { cols: clampedCols, rows: clampedRows } = clampTerminalViewport(cols, rows)

      const modeChoice = this.displayModes.holdChoice(ptyId)

      const currentSize = this.readSize(ptyId)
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
        this.displayModes.currentChoice(ptyId) !== modeChoice
      ) {
        return {
          cols: result.state.cols,
          rows: result.state.rows,
          previousCols,
          previousRows,
          mode: 'mobile-fit'
        }
      }

      this.drivers.cancelDesktopReclaim(ptyId)
      phones.cancelRestore(ptyId)

      if (this.displayModes.isPinnedToDesktop(ptyId)) {
        this.displayModes.commit(ptyId, 'auto')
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
}
