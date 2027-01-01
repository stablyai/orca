import { FitAddon, type ITerminalDimensions } from '@xterm/addon-fit'
import type { Terminal } from '@xterm/xterm'
import type { ManagedPane } from '../pane-manager-types'
import {
  getPaneWebglDpr,
  repairPaneWebglCanvasDpr
} from '../terminal-rendering/terminal-canvas-dpr-repair'
import {
  canMeasurePaneForFit,
  flushDeferredPaneMetricOptionsIfMeasurable
} from './pane-fit-measurability'
import {
  matchesRendererDpr,
  type PaneCellMeasurement,
  readTerminalStableCellSize
} from './read-terminal-stable-cell-size'
import { terminalGridSizeForBox } from './terminal-grid-size-for-box'

/** FitAddon whose proposal (and so fit()) is a function of the box, not of the grid it fits from. */
export class StableCellFitAddon extends FitAddon {
  private stableCellTerminal: Terminal | null = null
  private lastFitDpr?: number

  constructor(
    private readonly measurement?: () => PaneCellMeasurement,
    private readonly onFit?: (usedWebgl: boolean, confirmed: boolean) => boolean
  ) {
    super()
  }

  public recordFit(source?: 'geometry-report'): void {
    this.recordMeasurement(this.measurement?.(), source === 'geometry-report')
  }

  private recordMeasurement(
    mode: PaneCellMeasurement | undefined,
    confirmed: boolean,
    rendererDpr?: number
  ): void {
    const usedWebgl = mode === 'webgl' || mode === 'pending-webgl' || mode === 'hidden-webgl'
    if (!this.onFit?.(usedWebgl, confirmed)) {
      return
    }
    // Hidden WebGL proposals use the last fitted scale even when the window has changed monitors.
    if (mode === 'hidden-webgl' && this.lastFitDpr) {
      return
    }
    const terminal = this.stableCellTerminal
    const dpr = rendererDpr ?? terminal?.element?.ownerDocument.defaultView?.devicePixelRatio
    if (
      dpr &&
      terminal?.dimensions &&
      (mode === 'pending-webgl' || matchesRendererDpr(terminal.dimensions, dpr))
    ) {
      this.lastFitDpr = dpr
    }
  }

  public adoptPrewarmGrid(pane: ManagedPane, cols: number, rows: number): void {
    if (this.measurement?.() !== 'prewarm') {
      return
    }
    flushDeferredPaneMetricOptionsIfMeasurable(pane)
    if (!canMeasurePaneForFit(pane)) {
      return
    }
    // Two monitors can fit the same number of columns but different numbers of rows.
    const currentDpr = pane.container.ownerDocument.defaultView?.devicePixelRatio
    const stale = () => {
      const dpr = getPaneWebglDpr(pane)
      return dpr && dpr !== currentDpr
    }
    const matches = () => {
      const grid = this.proposeFor()
      // On the current monitor, a changed pane height does not invalidate the column fit.
      return grid?.cols === cols && (!stale() || grid.rows === rows)
    }
    if (!matches() && (!stale() || repairPaneWebglCanvasDpr(pane) !== 'repaired' || !matches())) {
      return
    }
    this.recordMeasurement('webgl', true, getPaneWebglDpr(pane))
  }

  public override activate(terminal: Terminal): void {
    this.stableCellTerminal = terminal
    super.activate(terminal)
  }

  public override proposeDimensions(): ITerminalDimensions | undefined {
    return this.proposeFor(this.measurement?.())
  }

  /** The columns that fit once the box is this many pixels narrower. */
  public proposeColsNarrowedBy(lostWidth: number): number | undefined {
    return this.proposeFor(this.measurement?.(), lostWidth)?.cols
  }

  private proposeFor(mode?: PaneCellMeasurement, lostWidth = 0): ITerminalDimensions | undefined {
    const terminal = this.stableCellTerminal
    const parent = terminal?.element?.parentElement
    if (!terminal?.element || !parent) {
      return undefined
    }
    const cell = readTerminalStableCellSize(terminal, mode, this.lastFitDpr)
    if (!cell) {
      return undefined
    }
    const view = terminal.element.ownerDocument.defaultView
    if (!view) {
      return super.proposeDimensions()
    }
    const parentStyle = view.getComputedStyle(parent)
    const style = view.getComputedStyle(terminal.element)
    return terminalGridSizeForBox(
      {
        width: (Number.parseInt(parentStyle.getPropertyValue('width'), 10) || 0) - lostWidth,
        height: Number.parseInt(parentStyle.getPropertyValue('height'), 10) || 0
      },
      {
        cell,
        padding: {
          top: Number.parseInt(style.getPropertyValue('padding-top'), 10) || 0,
          right: Number.parseInt(style.getPropertyValue('padding-right'), 10) || 0,
          bottom: Number.parseInt(style.getPropertyValue('padding-bottom'), 10) || 0,
          left: Number.parseInt(style.getPropertyValue('padding-left'), 10) || 0
        },
        scrollback: terminal.options.scrollback,
        scrollbar: terminal.options.scrollbar
      }
    )
  }
}
