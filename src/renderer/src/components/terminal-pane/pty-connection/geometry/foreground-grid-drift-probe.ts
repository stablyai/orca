import type { ManagedPaneInternal } from '@/lib/pane-manager/pane-manager-types'
import { requestStablePaneFit } from '@/lib/pane-manager/terminal-fit/pane-fit-resize-observer'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const FOREGROUND_GRID_DRIFT_CHECK_MIN_MS = 250
// Backstop for drift no resize/reveal signal reports once a probe has matched the fit.
const FOREGROUND_GRID_DRIFT_SETTLED_RECHECK_MS = 1000

type ForegroundGridDriftProbeSession = Pick<
  ConnectPanePtySession,
  | 'disposed'
  | 'pane'
  | 'deps'
  | 'shouldSuppressDesktopPtyResize'
  | 'terminalSelectionFitGuard'
  | 'measureTerminalGridFitDrift'
  | 'ptySizeReassertion'
>

/** Repairs xterm grids that drifted from the fit without a pane resize, throttled on foreground output. */
export class ForegroundGridDriftProbe {
  // Why: proposeDimensions() forces style/layout; after a matching probe, wait for a geometry signal or the backstop.
  private settled = false
  private pendingFrame: number | null = null
  private lastCheckAt = Number.NEGATIVE_INFINITY
  private trailingTimer: ReturnType<typeof setTimeout> | null = null
  private trailingDeadline = Number.POSITIVE_INFINITY

  constructor(private readonly session: ForegroundGridDriftProbeSession) {}

  /** The pane's geometry may have moved, so the last match no longer slows the next check. */
  noteGeometryChange(): void {
    this.settled = false
  }

  schedule(force = false): void {
    if (
      !this.canProbe() ||
      this.pendingFrame !== null ||
      (!force && this.session.terminalSelectionFitGuard?.isActive())
    ) {
      return
    }
    const now = performance.now()
    const minIntervalMs = this.settled
      ? FOREGROUND_GRID_DRIFT_SETTLED_RECHECK_MS
      : FOREGROUND_GRID_DRIFT_CHECK_MIN_MS
    if (!force && now - this.lastCheckAt < minIntervalMs) {
      this.scheduleTrailing(now, minIntervalMs)
      return
    }
    this.clearTrailing()
    this.lastCheckAt = now
    this.pendingFrame = requestAnimationFrame(() => {
      this.pendingFrame = null
      this.probe()
    })
  }

  dispose(): void {
    if (this.pendingFrame !== null) {
      cancelAnimationFrame(this.pendingFrame)
      this.pendingFrame = null
    }
    this.clearTrailing()
  }

  private canProbe(): boolean {
    return (
      !this.session.disposed &&
      this.session.deps.isVisibleRef.current &&
      !this.session.shouldSuppressDesktopPtyResize()
    )
  }

  // Why: the last write in a burst may land inside the interval; one trailing probe keeps drift from sticking once output stops.
  private scheduleTrailing(now: number, minIntervalMs: number): void {
    const deadline = this.lastCheckAt + minIntervalMs
    if (this.trailingTimer !== null && deadline >= this.trailingDeadline) {
      return
    }
    this.clearTrailing()
    this.trailingDeadline = deadline
    this.trailingTimer = setTimeout(
      () => {
        this.trailingTimer = null
        this.schedule()
      },
      Math.ceil(minIntervalMs - (now - this.lastCheckAt))
    )
  }

  private clearTrailing(): void {
    if (this.trailingTimer !== null) {
      clearTimeout(this.trailingTimer)
      this.trailingTimer = null
    }
  }

  private probe(): void {
    const { session } = this
    if (!this.canProbe() || session.terminalSelectionFitGuard?.isActive()) {
      return
    }
    const drift = session.measureTerminalGridFitDrift()
    this.settled = drift === 'matched'
    if (drift === 'drifted') {
      requestStablePaneFit(session.pane as ManagedPaneInternal, () =>
        session.ptySizeReassertion.request({ fit: false })
      )
    }
  }
}
