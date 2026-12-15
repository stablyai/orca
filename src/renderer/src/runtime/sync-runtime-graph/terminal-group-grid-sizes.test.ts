// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getCachedTerminalGroupGridSizes,
  invalidateTerminalGroupGridSizes,
  resetTerminalGroupGridSizesForTests,
  trackTerminalGroupGridSizeObserver
} from './terminal-group-grid-sizes'

type FakeMeasurablePane = {
  container: HTMLDivElement
  terminal: {
    element: HTMLDivElement
    options: { fontSize: number; scrollback: number }
  }
}

const { mockedEntries, deferredPanes } = vi.hoisted(() => {
  const entries: [string, unknown][] = []
  const deferred = new WeakSet<FakeMeasurablePane>()
  return { mockedEntries: { current: entries }, deferredPanes: deferred }
})

vi.mock('../hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry', () => ({
  mountedTerminalTabEntries: () => mockedEntries.current
}))

vi.mock('@/lib/pane-manager/terminal-fit/read-terminal-stable-cell-size', () => ({
  readTerminalStableCellSize: () => ({ width: 8, height: 16 })
}))

vi.mock('@/lib/pane-manager/terminal-fit/pane-metric-options-deferral', () => ({
  hasDeferredPaneMetricOptions: (pane: FakeMeasurablePane) => deferredPanes.has(pane)
}))

type PaneChrome = {
  paddingY: number
  headerHeight?: number
  cardBorder?: number
  cardInset?: number
  /** A card border on the pane root itself, as split terminals draw it. */
  rootBorder?: number
  /** Flush groups overhang the body by 1px left, right and bottom (terminal.css [data-flush-edges]). */
  flushEdges?: boolean
}

function mountMeasurablePane(
  fontSize = 14,
  chrome?: PaneChrome
): { pane: FakeMeasurablePane; cleanup: () => void } {
  const workbench = document.createElement('div')
  workbench.setAttribute('data-terminal-workbench-container', '')
  workbench.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)

  const body = document.createElement('div')
  body.dataset.tabGroupBodyId = 'group-1'
  body.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)

  // Mirrors terminal.css: the pane root insets its card, the card's border sits outside the host,
  // and a header sits above the host's top padding.
  const inset = chrome?.cardInset ?? 0
  const border = chrome?.cardBorder ?? 0
  const top = chrome ? (chrome.headerHeight ?? 0) + chrome.paddingY : 0
  const rootBorder = chrome?.rootBorder ?? 0
  const overhang = chrome?.flushEdges ? 1 : 0
  const root = document.createElement('div')
  root.className = 'terminal-pane-root'
  root.style.padding = `${inset}px`
  for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
    root.style.setProperty(`border-${side.toLowerCase()}-width`, `${rootBorder}px`)
    root.style.setProperty(`border-${side.toLowerCase()}-style`, 'solid')
    root.style.setProperty(
      `margin-${side.toLowerCase()}`,
      side === 'Top' ? '0px' : `-${overhang}px`
    )
  }
  const container = document.createElement('div')
  const paneWidth = 800 + 2 * overhang - 2 * rootBorder - 2 * inset
  const paneHeight = 600 + overhang - 2 * rootBorder - 2 * inset
  container.getBoundingClientRect = () => new DOMRect(inset, inset, paneWidth, paneHeight)
  const host = document.createElement('div')
  const hostHeight = paneHeight - 2 * border - (chrome ? top + chrome.paddingY : 0)
  if (chrome) {
    host.style.setProperty('--pane-padding-y', `${chrome.paddingY}px`)
    host.style.marginTop = `${top}px`
  }
  host.getBoundingClientRect = () =>
    new DOMRect(inset + border, inset + border + top, paneWidth - 2 * border, hostHeight)
  const termEl = document.createElement('div')
  host.appendChild(termEl)
  container.appendChild(host)
  root.appendChild(container)
  body.appendChild(root)
  workbench.appendChild(body)
  document.body.appendChild(workbench)

  const pane = {
    container,
    terminal: {
      element: termEl,
      options: { fontSize, scrollback: 1000 }
    }
  }
  mockedEntries.current = [
    [
      'tab-1',
      {
        getManager: () => ({
          getPanes: () => [pane]
        })
      }
    ]
  ]

  return {
    pane,
    cleanup: () => {
      mockedEntries.current = []
      workbench.remove()
    }
  }
}

describe('getCachedTerminalGroupGridSizes', () => {
  afterEach(() => {
    mockedEntries.current = []
    resetTerminalGroupGridSizesForTests()
    vi.restoreAllMocks()
  })

  it('caches DOM measurements while workbench-observed and invalidates on appearance, padding, or explicit invalidation', () => {
    const { cleanup } = mountMeasurablePane(14)
    const settings = {
      terminalFontFamily: 'Menlo',
      terminalLineHeight: 1.2,
      terminalPaddingX: 4,
      terminalPaddingY: 4
    }
    trackTerminalGroupGridSizeObserver(1, true)
    try {
      const querySpy = vi.spyOn(document, 'querySelectorAll')

      const first = getCachedTerminalGroupGridSizes(14, settings)
      const callsAfterFirst = querySpy.mock.calls.length
      const second = getCachedTerminalGroupGridSizes(14, settings)

      expect(first).toBeDefined()
      expect(second).toBe(first)
      expect(callsAfterFirst).toBeGreaterThan(0)
      expect(querySpy).toHaveBeenCalledTimes(callsAfterFirst)

      // Appearance and padding settings changes invalidate cache.
      const remeasuredFont = getCachedTerminalGroupGridSizes(14, {
        ...settings,
        terminalFontFamily: 'JetBrains Mono'
      })
      const callsAfterFont = querySpy.mock.calls.length
      expect(remeasuredFont).toEqual(first)
      expect(callsAfterFont).toBeGreaterThan(callsAfterFirst)

      const remeasuredPadding = getCachedTerminalGroupGridSizes(14, {
        ...settings,
        terminalPaddingX: 12
      })
      const callsAfterPadding = querySpy.mock.calls.length
      expect(remeasuredPadding).toEqual(first)
      expect(callsAfterPadding).toBeGreaterThan(callsAfterFont)

      // Letter spacing changes cell width, so a cached measurement would size panes wrong.
      // Keep padding as in the previous call so only spacing changes.
      const remeasuredSpacing = getCachedTerminalGroupGridSizes(14, {
        ...settings,
        terminalPaddingX: 12,
        terminalLetterSpacing: 2
      })
      const callsAfterSpacing = querySpy.mock.calls.length
      expect(remeasuredSpacing).toEqual(first)
      expect(callsAfterSpacing).toBeGreaterThan(callsAfterPadding)

      invalidateTerminalGroupGridSizes()
      const third = getCachedTerminalGroupGridSizes(14, settings)
      const callsAfterInvalidate = querySpy.mock.calls.length
      expect(third).toEqual(first)
      expect(callsAfterInvalidate).toBeGreaterThan(callsAfterSpacing)

      // Different font size misses and clears cache without caching undefined as a stale hit.
      const zoomed = getCachedTerminalGroupGridSizes(16, settings)
      expect(zoomed).toBeUndefined()
      const afterMiss = getCachedTerminalGroupGridSizes(14, settings)
      expect(afterMiss).toEqual(third)
      expect(querySpy.mock.calls.length).toBeGreaterThan(callsAfterInvalidate)
    } finally {
      trackTerminalGroupGridSizeObserver(-1, true)
      cleanup()
    }
  })

  it('skips panes with deferred metric options so stale pre-flush cells are never cached', () => {
    const { pane, cleanup } = mountMeasurablePane(14)
    deferredPanes.add(pane)
    trackTerminalGroupGridSizeObserver(1, true)
    try {
      expect(getCachedTerminalGroupGridSizes(14)).toBeUndefined()
      deferredPanes.delete(pane)
      expect(getCachedTerminalGroupGridSizes(14)).toBeDefined()
    } finally {
      trackTerminalGroupGridSizeObserver(-1, true)
      cleanup()
    }
  })

  it('bypasses cache when only non-workbench (floating) observers or zero observers are active', () => {
    const { cleanup } = mountMeasurablePane(14)
    trackTerminalGroupGridSizeObserver(1, false)
    try {
      const querySpy = vi.spyOn(document, 'querySelectorAll')
      const first = getCachedTerminalGroupGridSizes(14)
      const callsAfterFirst = querySpy.mock.calls.length
      const second = getCachedTerminalGroupGridSizes(14)
      expect(first).toBeDefined()
      expect(second).toEqual(first)
      expect(querySpy.mock.calls.length).toBeGreaterThan(callsAfterFirst)
    } finally {
      trackTerminalGroupGridSizeObserver(-1, false)
      cleanup()
    }
  })

  it('predicts the grid of a new tab whose single pane is an inset, bordered card', () => {
    // Inset and border exaggerated so a missed term shifts the grid by whole cells.
    const card = mountMeasurablePane(14, { paddingY: 4, cardBorder: 8, cardInset: 20 })
    try {
      // Host box 744x536: (744 - 14px scrollbar) / 8px cells, 536 / 16px cells.
      expect(getCachedTerminalGroupGridSizes(14)?.groups['group-1']).toEqual({ cols: 91, rows: 33 })
    } finally {
      card.cleanup()
    }
  })

  it('predicts the grid of a new tab whose card border sits on the pane root and overhangs flush edges', () => {
    // Root border exaggerated so a missed border or overhang shifts the grid by whole cells.
    const card = mountMeasurablePane(14, { paddingY: 4, rootBorder: 8, flushEdges: true })
    try {
      // Host box 786x577: 800 + 2 overhang - 16 border wide; 600 + 1 overhang - 16 border - 8 padding high.
      // (786 - 14px scrollbar) / 8px cells, 577 / 16px cells.
      expect(getCachedTerminalGroupGridSizes(14)?.groups['group-1']).toEqual({ cols: 96, rows: 36 })
    } finally {
      card.cleanup()
    }
  })

  it.each([4, 40])(
    'preserves the pane header height in the predicted new-tab grid (padding %ipx)',
    (paddingY) => {
      const headed = mountMeasurablePane(14, {
        paddingY,
        headerHeight: 28,
        cardBorder: 8,
        cardInset: 20
      })
      try {
        // Host height = 600 - 40 inset - 16 border - (28 header + 2 * paddingY); rows = floor(hostHeight / 16).
        const expectedRows = Math.floor((600 - 40 - 16 - (28 + 2 * paddingY)) / 16)
        expect(getCachedTerminalGroupGridSizes(14)?.groups['group-1']).toEqual({
          cols: 91,
          rows: expectedRows
        })
      } finally {
        headed.cleanup()
      }
    }
  )
})
