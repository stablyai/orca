// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { notifyPaneFitSucceeded } from '@/lib/pane-manager/terminal-fit/pane-fit-webgl-attach-signal'
import {
  getCachedTerminalGroupGridSizes,
  resetTerminalGroupGridSizesForTests,
  trackTerminalGroupGridSizeObserver
} from './terminal-group-grid-sizes'
import { graphState } from './graph-state'
import { setRuntimeGraphStoreStateGetter, setRuntimeGraphSyncEnabled } from './graph-sync-scheduler'

type FakePane = {
  container: HTMLDivElement
  terminal: {
    element: HTMLDivElement
    options: { fontSize: number; scrollback: number }
  }
}

const { mockedEntries, cellSize } = vi.hoisted(() => {
  const entries: [string, unknown][] = []
  return {
    mockedEntries: { current: entries },
    cellSize: { width: 8, height: 16 }
  }
})

vi.mock('../hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry', () => ({
  mountedTerminalTabEntries: () => mockedEntries.current,
  subscribeMountedTerminalTabChanges: () => () => undefined
}))

vi.mock('@/lib/pane-manager/terminal-fit/read-terminal-stable-cell-size', () => ({
  readTerminalStableCellSize: () => ({ width: cellSize.width, height: cellSize.height })
}))

vi.mock('@/lib/pane-manager/terminal-fit/pane-metric-options-deferral', () => ({
  hasDeferredPaneMetricOptions: () => false
}))

function mountPane(fontSize = 14): { pane: FakePane; cleanup: () => void } {
  const workbench = document.createElement('div')
  workbench.setAttribute('data-terminal-workbench-container', '')
  workbench.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)

  const body = document.createElement('div')
  body.dataset.tabGroupBodyId = 'group-1'
  body.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)

  const root = document.createElement('div')
  root.className = 'terminal-pane-root'
  const container = document.createElement('div')
  container.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
  const host = document.createElement('div')
  host.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600)
  const termEl = document.createElement('div')
  host.appendChild(termEl)
  container.appendChild(host)
  root.appendChild(container)
  body.appendChild(root)
  workbench.appendChild(body)
  document.body.appendChild(workbench)

  const pane: FakePane = {
    container,
    terminal: { element: termEl, options: { fontSize, scrollback: 1000 } }
  }
  mockedEntries.current = [['tab-1', { getManager: () => ({ getPanes: () => [pane] }) }]]
  return {
    pane,
    cleanup: () => {
      mockedEntries.current = []
      workbench.remove()
    }
  }
}

function toManagedPaneDouble(pane: FakePane): ManagedPane {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: happy-dom test double supplies the terminal and container fields read by the fit recheck gate.
  return pane as unknown as ManagedPane
}

describe('graph-sync-scheduler pane-fit grid recheck gate', () => {
  afterEach(() => {
    vi.useRealTimers()
    setRuntimeGraphSyncEnabled(false)
    setRuntimeGraphStoreStateGetter(null)
    graphState.publishedTerminalGroupGridSizesKey = ''
    mockedEntries.current = []
    cellSize.width = 8
    cellSize.height = 16
    resetTerminalGroupGridSizesForTests()
    vi.restoreAllMocks()
  })

  it('skips grid-size invalidation and deferred reflow on inner pane fits when metrics are unchanged', () => {
    vi.useFakeTimers()
    const { pane, cleanup } = mountPane(14)
    const store = createTestStore()
    const settings = createGlobalSettingsFixture({
      terminalFontSize: 14,
      terminalFontFamily: 'Menlo'
    })
    seedStore(store, { settings })
    setRuntimeGraphStoreStateGetter(store.getState)
    setRuntimeGraphSyncEnabled(true)
    // Clear the initial sync timer armed by setRuntimeGraphSyncEnabled(true).
    if (graphState.syncTimer) {
      clearTimeout(graphState.syncTimer)
      graphState.syncTimer = null
      graphState.syncScheduled = false
    }
    trackTerminalGroupGridSizeObserver(1, true)
    try {
      const initial = getCachedTerminalGroupGridSizes(14, settings)
      expect(initial).toBeDefined()
      graphState.publishedTerminalGroupGridSizesKey = JSON.stringify(initial)

      const querySpy = vi.spyOn(document, 'querySelectorAll')

      // Inner pane split/move/equalize fit with identical cell size: zero DOM re-measurement, zero sync.
      notifyPaneFitSucceeded(toManagedPaneDouble(pane))
      vi.advanceTimersByTime(200)
      expect(querySpy).not.toHaveBeenCalled()
      expect(graphState.syncScheduled).toBe(false)
      expect(getCachedTerminalGroupGridSizes(14, settings)).toBe(initial)

      // Webfont load / renderer cell shift: invalidates cache and schedules a recheck + graph sync.
      cellSize.width = 10
      notifyPaneFitSucceeded(toManagedPaneDouble(pane))
      vi.advanceTimersByTime(100)
      expect(querySpy).toHaveBeenCalled()
      expect(graphState.syncScheduled).toBe(true)
    } finally {
      trackTerminalGroupGridSizeObserver(-1, true)
      cleanup()
    }
  })

  it('still rechecks on pane fit when no grid size has been published yet', () => {
    vi.useFakeTimers()
    const { pane, cleanup } = mountPane(14)
    const store = createTestStore()
    seedStore(store, { settings: createGlobalSettingsFixture({ terminalFontSize: 14 }) })
    setRuntimeGraphStoreStateGetter(store.getState)
    setRuntimeGraphSyncEnabled(true)
    if (graphState.syncTimer) {
      clearTimeout(graphState.syncTimer)
      graphState.syncTimer = null
      graphState.syncScheduled = false
    }
    graphState.publishedTerminalGroupGridSizesKey = 'null'
    trackTerminalGroupGridSizeObserver(1, true)
    try {
      notifyPaneFitSucceeded(toManagedPaneDouble(pane))
      vi.advanceTimersByTime(100)
      expect(graphState.syncScheduled).toBe(true)
    } finally {
      trackTerminalGroupGridSizeObserver(-1, true)
      cleanup()
    }
  })
})
