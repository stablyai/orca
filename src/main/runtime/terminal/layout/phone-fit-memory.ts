import type { TerminalGrid } from '#shared/workspace-layout/terminal-tab-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { PaneGridRecorder } from './pane-grid-recording'
import type { PhoneViewers } from './phone-viewers'
import type { TerminalSizeHost } from './terminal-size-host'
import type { TerminalSizeRecords } from './terminal-size-records'

// Finite holds must exceed legacy 300ms debounce and cannot exceed one hour.
const MOBILE_AUTO_RESTORE_FIT_MIN_MS = 5_000

const MOBILE_AUTO_RESTORE_FIT_MAX_MS = 60 * 60 * 1000

type Grid = { cols: number; rows: number }

/** How long a phone's fit is held after it leaves, and the pane grids saved so it can be given back. */
export class PhoneFitMemory {
  private paneGrids: PaneGridRecorder | null = null

  constructor(
    private readonly host: Pick<
      TerminalSizeHost,
      'getStore' | 'getTerminalSize' | 'savedPaneGrid' | 'applyLayoutCommand'
    >,
    private readonly records: TerminalSizeRecords,
    private readonly phones: PhoneViewers
  ) {
    this.store?.onSettingsChanged?.((updates) => {
      if (updates.mobileAutoRestoreFitMs !== undefined) {
        this.syncHoldPreference()
      }
    })
  }

  private get store(): RuntimeStore | null {
    return this.host.getStore()
  }

  /** Remembers a resized terminal's grid on the pane showing it. */
  notePaneGrid(ptyId: string, cols: number, rows: number): void {
    const held = this.records.fitOverrides.get(ptyId)
    const desktopBeforePhone =
      held?.previousCols != null &&
      held.previousRows != null &&
      held.cols === cols &&
      held.rows === rows &&
      this.getAutoRestoreMs() == null
        ? { cols: held.previousCols, rows: held.previousRows }
        : undefined
    this.recorder().record(ptyId, {
      cols,
      rows,
      ...(desktopBeforePhone && { desktopBeforePhone })
    })
  }

  recordGrid(ptyId: string, grid: TerminalGrid): void {
    this.recorder().record(ptyId, grid)
  }

  /** A terminal that never resizes still restarts at the grid it started at. */
  notePaneStartGrid(ptyId: string, grid: Grid, keepSaved: boolean): void {
    this.recorder().recordStart(ptyId, grid, keepSaved)
  }

  flushPane(ptyId: string): Promise<void> | undefined {
    return this.paneGrids?.flushPane(ptyId)
  }

  /** Writes each grid still waiting out its burst; null when none waits. */
  flush(): Promise<void> | null {
    return this.paneGrids?.flush() ?? null
  }

  forget(ptyId: string): void {
    this.paneGrids?.forget(ptyId)
  }

  private recorder(): PaneGridRecorder {
    this.paneGrids ??= new PaneGridRecorder({
      sessions: () =>
        (this.store?.getAllWorkspaceSessionPartitionIds?.() ?? []).flatMap((hostId) => {
          const session = this.store?.getWorkspaceSession?.(hostId)
          return session ? [session] : []
        }),
      apply: (command) => this.host.applyLayoutCommand(command)
    })
    return this.paneGrids
  }

  // Only resume a saved phone grid if no desktop layout or resize has superseded it.
  savedBaseline(ptyId: string, currentSize?: Grid | null): Grid | undefined {
    if (
      !this.store?.getWorkspaceSession ||
      this.records.layouts.has(ptyId) ||
      this.paneGrids?.hasReleasedPhoneFit(ptyId) ||
      this.getAutoRestoreMs() != null
    ) {
      return
    }
    const size = currentSize === undefined ? this.host.getTerminalSize(ptyId) : currentSize
    if (!size) {
      return
    }
    const saved = this.host.savedPaneGrid(ptyId)
    return saved?.desktopBeforePhone && saved.cols === size.cols && saved.rows === size.rows
      ? (this.records.rendererSizes.get(ptyId) ?? saved.desktopBeforePhone)
      : undefined
  }

  // Null holds indefinitely; clamp finite persisted values to useful bounds.
  getAutoRestoreMs(): number | null {
    const raw = this.store?.getSettings().mobileAutoRestoreFitMs ?? null
    if (raw == null) {
      return null
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      return null
    }
    return Math.min(Math.max(raw, MOBILE_AUTO_RESTORE_FIT_MIN_MS), MOBILE_AUTO_RESTORE_FIT_MAX_MS)
  }

  // Indefinite mode cancels pending timers; finite changes apply only to the next unsubscribe, avoiding surprise restores of already-held terminals.
  setAutoRestoreMs(ms: number | null): number | null {
    if (!this.store?.updateSettings) {
      return this.getAutoRestoreMs()
    }
    let normalized: number | null
    if (ms == null) {
      normalized = null
    } else if (typeof ms !== 'number' || !Number.isFinite(ms)) {
      normalized = null
    } else {
      normalized = Math.min(
        Math.max(ms, MOBILE_AUTO_RESTORE_FIT_MIN_MS),
        MOBILE_AUTO_RESTORE_FIT_MAX_MS
      )
    }
    this.store.updateSettings({ mobileAutoRestoreFitMs: normalized }, { notifyListeners: true })
    if (!this.store.onSettingsChanged) {
      this.syncHoldPreference()
    }
    return normalized
  }

  private syncHoldPreference(): void {
    if (this.getAutoRestoreMs() == null) {
      this.phones.cancelAllRestores()
    }
    // Changing the hold policy can add or remove the saved baseline without a resize.
    for (const [ptyId, held] of this.records.fitOverrides) {
      this.notePaneGrid(ptyId, held.cols, held.rows)
    }
  }
}
