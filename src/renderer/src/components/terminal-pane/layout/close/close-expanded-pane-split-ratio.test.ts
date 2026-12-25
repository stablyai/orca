// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { TerminalPaneManagerOptionsContext } from '../../mounting/terminal-pane-mount-context'
import { isElementDisplayNone } from '@/lib/pane-manager/terminal-fit/pane-display-visibility'

const { measuredFits } = vi.hoisted(() => {
  const measuredFits: { paneId: number; zoomed: boolean }[] = []
  return { measuredFits }
})

// happy-dom has no canvas, so xterm cannot open; the split DOM is all this test reads.
vi.mock('@/lib/pane-manager/pane-lifecycle', async (importOriginal) => {
  const actual: object = await importOriginal()
  return { ...actual, openTerminal: () => {} }
})

// Records what a real fit would measure; it skips display:none panes, so those never resize their PTY.
vi.mock('@/lib/pane-manager/terminal-fit/pane-fit', async (importOriginal) => {
  const actual: object = await importOriginal()
  return {
    ...actual,
    safeFit: (pane: ManagedPane) => {
      if (isElementDisplayNone(pane.container)) {
        return false
      }
      measuredFits.push({
        paneId: pane.id,
        zoomed: pane.container.hasAttribute('data-pane-zoomed')
      })
      return true
    }
  }
})

vi.mock('@/runtime/sync-runtime-graph/graph-sync-scheduler', async (importOriginal) => {
  const actual: object = await importOriginal()
  return { ...actual, scheduleRuntimeGraphSync: () => {} }
})

const { PaneManager } = await import('@/lib/pane-manager/pane-manager')
const { replayTerminalLayout } = await import('../terminal-layout-replay')
const { serializeTerminalLayout } =
  await import('@/lib/terminal/layout/terminal-layout-dom-serialization')
const { createExpandCollapseActions } = await import('../expand/expanded-pane-layout')
const { createTerminalPaneManagerOptions } =
  await import('../../mounting/terminal-pane-manager-options')

const TOP_LEFT = '11111111-1111-4111-8111-111111111111'
const BOTTOM_LEFT = '22222222-2222-4222-8222-222222222222'
const RIGHT = '33333333-3333-4333-8333-333333333333'

// Outer split 0.75, its left side split into top and bottom.
const NESTED_SNAPSHOT: TerminalLayoutSnapshot = {
  root: {
    type: 'split',
    direction: 'vertical',
    ratio: 0.75,
    first: {
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', leafId: TOP_LEFT },
      second: { type: 'leaf', leafId: BOTTOM_LEFT }
    },
    second: { type: 'leaf', leafId: RIGHT }
  },
  activeLeafId: TOP_LEFT,
  expandedLeafId: null
}

let root: HTMLDivElement
let manager: InstanceType<typeof PaneManager>
let expandedPaneIdRef: { current: number | null }
let expand: ReturnType<typeof createExpandCollapseActions>
let paneIdByLeafId: Map<string, number>

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  root = document.body.appendChild(document.createElement('div'))
  const managerRef: { current: InstanceType<typeof PaneManager> | null } = { current: null }
  expandedPaneIdRef = { current: null }
  const expandedStyleSnapshotRef = {
    current: new Map<HTMLElement, { display: string; flex: string }>()
  }
  expand = createExpandCollapseActions({
    expandedPaneIdRef,
    expandedStyleSnapshotRef,
    containerRef: { current: root },
    managerRef,
    setExpandedPaneId: () => {},
    setTabPaneExpanded: () => {},
    pendingPaneSizeRefreshFrameIdsRef: { current: [] },
    tabId: 'tab-1',
    persistLayoutSnapshot: () => {}
  })
  const context = {
    deps: {
      tabId: 'tab-1',
      worktreeId: 'wt-1',
      settingsRef: { current: null },
      managerRef,
      paneTransportsRef: { current: new Map() },
      panePtyBindingsRef: { current: new Map() },
      isVisibleRef: { current: true },
      expandedStyleSnapshotRef,
      syncExpandedLayout: expand.syncExpandedLayout,
      restructureWhileUnzoomed: expand.restructureWhileUnzoomed
    },
    ptyDeps: {},
    getUrlOpenLinkHint: () => '',
    syncCanExpandState: () => {},
    syncPaneCount: () => {},
    syncPaneLayoutRevision: () => {},
    queueResizeAll: () => {},
    shouldPersistLayout: () => false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies every field option construction and the close-path callbacks read.
  const managerOptionsContext = context as unknown as TerminalPaneManagerOptionsContext
  const options = createTerminalPaneManagerOptions(managerOptionsContext)
  manager = new PaneManager(root, {
    linkOpenHint: () => '',
    restructureWhileUnzoomed: options.restructureWhileUnzoomed,
    onLayoutChanged: options.onLayoutChanged
  })
  managerRef.current = manager
  paneIdByLeafId = replayTerminalLayout(manager, NESTED_SNAPSHOT, false)
  measuredFits.length = 0
})

afterEach(() => {
  manager.destroy()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function paneIdFor(leafId: string): number {
  const paneId = paneIdByLeafId.get(leafId)
  if (paneId === undefined) {
    throw new Error(`replayed layout is missing leaf ${leafId}`)
  }
  return paneId
}

function flexOf(paneId: number): number {
  const pane = manager.getPanes().find((candidate) => candidate.id === paneId)
  return Number.parseFloat(pane?.container.style.flex ?? '')
}

function serializedRoot() {
  const leafIdByPaneId = new Map(manager.getPanes().map((pane) => [pane.id, pane.leafId]))
  return serializeTerminalLayout(root, null, null, leafIdByPaneId).root
}

// Shell exit and runtime leaf close reach the same PaneManager.closePane as the user's close.
it.each(['closePane', 'retirePanePreservingPty', 'detachPaneForExternalMove'] as const)(
  '%s on the expanded pane keeps the outer split ratio on its promoted sibling',
  (removal) => {
    const topLeftId = paneIdFor(TOP_LEFT)
    expand.toggleExpandPane(topLeftId)
    expect(expandedPaneIdRef.current).toBe(topLeftId)

    manager[removal](topLeftId)

    expect(expandedPaneIdRef.current).toBeNull()
    expect(root.hasAttribute('data-pane-zoomed')).toBe(false)
    expect(flexOf(paneIdFor(BOTTOM_LEFT))).toBe(0.75)
    expect(serializedRoot()).toMatchObject({ type: 'split', ratio: 0.75 })
  }
)

it('closing a hidden sibling keeps the zoom and the outer ratio for the promoted expanded pane', () => {
  const topLeftId = paneIdFor(TOP_LEFT)
  expand.toggleExpandPane(topLeftId)

  manager.closePane(paneIdFor(BOTTOM_LEFT))

  expect(expandedPaneIdRef.current).toBe(topLeftId)
  expect(root.hasAttribute('data-pane-zoomed')).toBe(true)
  expand.toggleExpandPane(topLeftId)
  expect(flexOf(topLeftId)).toBe(0.75)
  expect(serializedRoot()).toMatchObject({ type: 'split', ratio: 0.75 })
})

// A fit at the unzoomed split size would send the expanded TUI a shrink-then-grow resize pair.
it.each([BOTTOM_LEFT, RIGHT])(
  'closing hidden pane %s fits only the expanded pane, at its zoomed size',
  (hiddenLeafId) => {
    const topLeftId = paneIdFor(TOP_LEFT)
    expand.toggleExpandPane(topLeftId)

    manager.closePane(paneIdFor(hiddenLeafId))

    expect(measuredFits).toEqual([{ paneId: topLeftId, zoomed: true }])
  }
)
