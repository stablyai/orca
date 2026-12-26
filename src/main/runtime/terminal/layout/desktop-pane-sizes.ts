import { clampTerminalViewport } from '#shared/terminal/viewport/terminal-viewport'
import type { RuntimeTerminalDriverController } from '../driver/runtime-terminal-driver-controller'
import type { PhoneFitMemory } from './phone-fit-memory'
import type { PhoneViewers } from './phone-viewers'
import type { RemoteDesktopTerminalFloor } from './remote-desktop-terminal-floor'
import type { TerminalLayouts } from './terminal-layouts'
import type { TerminalSizeHost } from './terminal-size-host'
import type { TerminalSizeRecords } from './terminal-size-records'

type DesktopPaneSizeParts = {
  records: TerminalSizeRecords
  phones: PhoneViewers
  phoneFits: PhoneFitMemory
  layouts: TerminalLayouts
  drivers: RuntimeTerminalDriverController
  remoteDesktops: RemoteDesktopTerminalFloor
}

/** Takes the sizes a desktop pane measures, and keeps them as what a phone's fit gives back. */
export class DesktopPaneSizes {
  constructor(
    private readonly host: Pick<TerminalSizeHost, 'getTerminalSize' | 'resizeHeadlessTerminal'>,
    private readonly parts: DesktopPaneSizeParts
  ) {}

  // Mirror accepted external PTY geometry so hidden-output restore parses at the same width.
  onExternalResize(ptyId: string, cols: number, rows: number): void {
    const { records, phoneFits, remoteDesktops } = this.parts
    // The pty:resize IPC handler is supposed to gate via `isResizeSuppressed`
    // before calling here, but defend against callers that don't.
    if (records.isResizeSuppressed()) {
      return
    }
    // Ignore exact phone-fit echoes so they cannot replace desktop baselines; differing fresh pane measurements remain valid.
    const activeOverride = records.fitOverrides.get(ptyId)
    if (activeOverride && activeOverride.cols === cols && activeOverride.rows === rows) {
      return
    }
    // Why: a successful host resize supersedes any target retained after a
    // failed viewer reclaim; a later viewer cycle must capture this new truth.
    remoteDesktops.clearStaleHostReclaimTarget(ptyId)
    this.host.resizeHeadlessTerminal(ptyId, cols, rows)
    phoneFits.notePaneGrid(ptyId, cols, rows)
    this.refresh(ptyId, cols, rows)
  }

  // Fresh pane measurements update restore baselines without resizing, bypassing cascade suppression and override-echo filtering.
  recordMeasured(ptyId: string, cols: number, rows: number): void {
    if (cols <= 0 || rows <= 0) {
      return
    }
    const { records, phoneFits, remoteDesktops } = this.parts
    // Trusted pane measurements must also update deferred host reclaim targets after a viewer leaves during phone-fit.
    remoteDesktops.updateHostReclaimTarget(ptyId, cols, rows)
    const prior = records.rendererSizes.get(ptyId)
    this.refresh(ptyId, cols, rows)
    if (prior?.cols === cols && prior.rows === rows) {
      return
    }
    const held = records.fitOverrides.get(ptyId)
    if (held) {
      held.previousCols = cols
      held.previousRows = rows
      if (phoneFits.getAutoRestoreMs() == null) {
        phoneFits.notePaneGrid(ptyId, held.cols, held.rows)
      }
    } else if (!records.layouts.has(ptyId)) {
      const size = this.host.getTerminalSize(ptyId)
      if (size && phoneFits.savedBaseline(ptyId, size)) {
        phoneFits.recordGrid(ptyId, {
          cols: size.cols,
          rows: size.rows,
          desktopBeforePhone: { cols, rows }
        })
      }
    }
  }

  async updateViewport(ptyId: string, viewport: { cols: number; rows: number }): Promise<boolean> {
    const { records, layouts, drivers } = this.parts
    const { cols, rows } = clampTerminalViewport(viewport.cols, viewport.rows)
    if (records.fitOverrides.has(ptyId) || drivers.get(ptyId).kind === 'mobile') {
      this.recordMeasured(ptyId, cols, rows)
      return true
    }
    if (records.isResizeSuppressed()) {
      return false
    }
    const releaseFreshLayout = records.freshLayouts.acquire(ptyId)
    try {
      const result = await layouts.enqueue(ptyId, { kind: 'desktop', cols, rows })
      if (result.ok) {
        this.refresh(ptyId, cols, rows)
      }
      return result.ok
    } finally {
      releaseFreshLayout()
    }
  }

  private refresh(ptyId: string, cols: number, rows: number): void {
    this.parts.records.rendererSizes.set(ptyId, { cols, rows })
    const inner = this.parts.phones.subscribers.get(ptyId)
    if (!inner) {
      return
    }
    // Update only existing baselines; peer subscribers that joined after phone-fit retain null.
    for (const sub of inner.values()) {
      if (sub.previousCols != null && sub.previousRows != null) {
        sub.previousCols = cols
        sub.previousRows = rows
      }
    }
  }
}
