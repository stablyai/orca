import { DESKTOP_FIT_RESIZE_SUPPRESSION_MS } from '#shared/terminal/pty/pty-cell-size'
import type { MobileDisplayModes } from './mobile-display-modes'
import { pickEarliestRestoreTarget } from './mobile-subscriber-picks'
import type { PhoneFitMemory } from './phone-fit-memory'
import type { PhoneViewers } from './phone-viewers'
import { TerminalLayoutQueue } from './terminal-layout-queue'
import type { ApplyLayoutResult, PtyLayoutState, PtyLayoutTarget } from './terminal-layout-state'
import type { TerminalSizeEvents } from './terminal-size-events'
import type { TerminalSizeHost } from './terminal-size-host'
import type { TerminalSizeRecords } from './terminal-size-records'

type TerminalLayoutParts = {
  records: TerminalSizeRecords
  phones: PhoneViewers
  phoneFits: PhoneFitMemory
  displayModes: MobileDisplayModes
  events: TerminalSizeEvents
}

/** Changes a terminal's size, one change at a time, and tells everyone showing it. */
export class TerminalLayouts {
  private readonly queue = new TerminalLayoutQueue({
    acceptsLayout: (ptyId) => this.parts.records.acceptsLayout(ptyId),
    isCurrentModeChoice: (ptyId, choice) => this.parts.displayModes.currentChoice(ptyId) === choice,
    apply: (ptyId, target) => this.apply(ptyId, target)
  })

  constructor(
    private readonly host: Pick<
      TerminalSizeHost,
      'getTerminalSize' | 'resizePty' | 'resizeHeadlessTerminal' | 'windowShows' | 'getNotifier'
    >,
    private readonly parts: TerminalLayoutParts
  ) {}

  enqueue(ptyId: string, target: PtyLayoutTarget, modeChoice?: symbol): Promise<ApplyLayoutResult> {
    return this.queue.enqueue(ptyId, target, modeChoice)
  }

  hasPendingPhoneFit(ptyId: string): boolean {
    return this.queue.hasPendingPhoneFit(ptyId)
  }

  /** Settles queued work as pty-exited. */
  drop(ptyId: string): void {
    this.queue.drop(ptyId)
  }

  // Keep restore fallback order in one place to prevent caller drift; 80x24 is the last resort.
  resolveDesktopRestoreTarget(ptyId: string): { cols: number; rows: number } {
    const { records, phones } = this.parts
    const inner = phones.subscribers.get(ptyId)
    if (inner) {
      const earliest = pickEarliestRestoreTarget(inner)
      if (earliest) {
        return { cols: earliest.previousCols, rows: earliest.previousRows }
      }
    }
    const renderer = records.rendererSizes.get(ptyId)
    if (renderer) {
      return { cols: renderer.cols, rows: renderer.rows }
    }
    // A preview may first register after the last subscriber left, while the PTY is still phone-sized.
    const held = records.fitOverrides.get(ptyId)
    if (held?.previousCols != null && held.previousRows != null) {
      return { cols: held.previousCols, rows: held.previousRows }
    }
    const size = this.host.getTerminalSize(ptyId)
    if (size) {
      return { cols: size.cols, rows: size.rows }
    }
    return { cols: 80, rows: 24 }
  }

  // Alone writes layout, fit overrides and PTY resize, except dead-PTY cleanup deletes.
  private async apply(ptyId: string, target: PtyLayoutTarget): Promise<ApplyLayoutResult> {
    const { records, phones, phoneFits, events } = this.parts
    // Why: re-check pty-exit at the head of the slot — the queue may have
    // accepted this target before onPtyExit ran.
    if (!records.acceptsLayout(ptyId)) {
      return { ok: false, reason: 'pty-exited' }
    }

    const prev = records.layouts.get(ptyId) ?? null
    const seq = (prev?.seq ?? 0) + 1
    const next: PtyLayoutState = { ...target, seq, appliedAt: Date.now() }

    const currentSize = this.host.getTerminalSize(ptyId)
    const dimsChanged = currentSize?.cols !== target.cols || currentSize?.rows !== target.rows
    const modeChanged = (prev?.kind ?? 'desktop') !== target.kind

    const prevFitOverride = records.fitOverrides.get(ptyId) ?? null
    const releasesSavedFit =
      !prev && target.kind !== 'phone' && !!phoneFits.savedBaseline(ptyId, currentSize)

    // Tentative writes — the resize is the point of no return.
    records.layouts.set(ptyId, next)
    if (target.kind === 'phone') {
      // Take cols and rows from one subscriber baseline atomically.
      const baseline = (() => {
        const inner = phones.subscribers.get(ptyId)
        if (!inner) {
          return null
        }
        return pickEarliestRestoreTarget(inner)
      })()
      records.fitOverrides.set(ptyId, {
        mode: 'mobile-fit',
        cols: target.cols,
        rows: target.rows,
        previousCols: baseline?.previousCols ?? null,
        previousRows: baseline?.previousRows ?? null,
        updatedAt: next.appliedAt,
        clientId: target.ownerClientId
      })
    } else {
      records.fitOverrides.delete(ptyId)
    }

    if (dimsChanged) {
      let ok = false
      try {
        const r = this.host.resizePty(ptyId, target.cols, target.rows)
        ok = r ?? true
      } catch (err) {
        console.error('[layout] ptyController.resize threw', { ptyId, err })
        ok = false
      }
      if (!ok) {
        // Roll back to pre-call snapshot. seq is NOT bumped on the wire
        // because we never emit below.
        if (prev) {
          records.layouts.set(ptyId, prev)
        } else {
          records.layouts.delete(ptyId)
        }
        if (prevFitOverride) {
          records.fitOverrides.set(ptyId, prevFitOverride)
        } else {
          records.fitOverrides.delete(ptyId)
        }
        return { ok: false, reason: 'resize-failed' }
      }
      this.host.resizeHeadlessTerminal(ptyId, target.cols, target.rows)
    }

    // Publish remote-desktop ownership even at equal geometry; also notify on override changes to repair inconsistent held banners (#7588).
    const overrideChanged =
      releasesSavedFit || (prevFitOverride != null) !== (target.kind === 'phone')
    if (dimsChanged || overrideChanged) {
      phoneFits.notePaneGrid(ptyId, target.cols, target.rows)
    }
    // Phone-fit grid changes keep mode and override set, but parked watchers still need the new dims.
    if (
      target.kind === 'remote-desktop' ||
      modeChanged ||
      overrideChanged ||
      (dimsChanged && target.kind === 'phone')
    ) {
      // Arm cascade suppression before desktop-fit notifications can provoke collateral renderer resizes.
      // Only the window hears of, and remeasures on, a fit of a terminal it shows.
      const windowShows = this.host.windowShows(ptyId)
      if (target.kind === 'desktop') {
        records.rendererSizes.delete(ptyId)
        if (windowShows) {
          records.suppressResizesForMs(DESKTOP_FIT_RESIZE_SUPPRESSION_MS)
        }
      }
      if (windowShows) {
        this.host
          .getNotifier()
          ?.terminalFitOverrideChanged(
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
      events.notifyFit(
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
    events.notifyResize(ptyId, {
      cols: target.cols,
      rows: target.rows,
      displayMode: target.kind === 'phone' ? 'phone' : 'desktop',
      reason: 'apply-layout',
      seq
    })

    return { ok: true, state: next }
  }

  // Successful take-back clears any remaining held-fit banner.
  releaseHeldFit(ptyId: string): void {
    const { records, events } = this.parts
    if (records.fitOverrides.has(ptyId)) {
      records.fitOverrides.delete(ptyId)
      if (this.host.windowShows(ptyId)) {
        this.host.getNotifier()?.terminalFitOverrideChanged(ptyId, 'desktop-fit', 0, 0)
      }
      events.notifyFit(ptyId, 'desktop-fit', 0, 0)
    }
  }

  notifyModeChange(ptyId: string, displayMode: 'desktop' | 'auto' | 'phone'): void {
    const size = this.host.getTerminalSize(ptyId)
    this.parts.events.notifyResize(ptyId, {
      cols: size?.cols ?? 0,
      rows: size?.rows ?? 0,
      displayMode,
      reason: displayMode === 'phone' ? 'restore-failed' : 'mode-change',
      seq: this.parts.records.layouts.get(ptyId)?.seq
    })
  }
}
