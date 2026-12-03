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

vi.mock('@/lib/pane-manager/terminal-fit/terminal-stable-cell-fit-addon', () => ({
  readTerminalStableCellSize: () => ({ width: 8, height: 16 })
}))

vi.mock('@/lib/pane-manager/terminal-fit/pane-metric-options-deferral', () => ({
  hasDeferredPaneMetricOptions: (pane: FakeMeasurablePane) => deferredPanes.has(pane)
}))

type PaneChrome = { paddingY: number; headerHeight?: number; cardBorder?: number }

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

  const container = document.createElement('div')
  container.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
  const host = document.createElement('div')
  // Mirrors terminal.css: a header replaces the top padding with its own height.
  const top = chrome ? (chrome.headerHeight ?? chrome.paddingY) : 0
  // A split pane's card border sits outside the host on every side.
  const border = chrome?.cardBorder ?? 0
  const hostHeight = (chrome ? 600 - top - chrome.paddingY : 600) - 2 * border
  if (chrome) {
    host.style.setProperty('--pane-padding-y', `${chrome.paddingY}px`)
    host.style.marginTop = `${top}px`
  }
  Object.defineProperty(container, 'clientLeft', { value: border })
  Object.defineProperty(container, 'clientTop', { value: border })
  host.getBoundingClientRect = () => new DOMRect(border, top + border, 800 - 2 * border, hostHeight)
  const termEl = document.createElement('div')
  host.appendChild(termEl)
  container.appendChild(host)
  body.appendChild(container)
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

      invalidateTerminalGroupGridSizes()
      const third = getCachedTerminalGroupGridSizes(14, settings)
      const callsAfterInvalidate = querySpy.mock.calls.length
      expect(third).toEqual(first)
      expect(callsAfterInvalidate).toBeGreaterThan(callsAfterPadding)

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

  it.each([4, 40])(
    'a bordered split card with a header gives the same new-tab grid as a bare pane (padding %ipx)',
    (paddingY) => {
      const bare = mountMeasurablePane(14, { paddingY })
      const bareGrid = getCachedTerminalGroupGridSizes(14)
      bare.cleanup()
      resetTerminalGroupGridSizesForTests()
      // Border exaggerated so a missed subtraction shifts the grid by whole cells.
      const headed = mountMeasurablePane(14, { paddingY, headerHeight: 28, cardBorder: 8 })
      try {
        expect(bareGrid?.groups['group-1']).toBeDefined()
        expect(getCachedTerminalGroupGridSizes(14)).toEqual(bareGrid)
      } finally {
        headed.cleanup()
      }
    }
  )
})
