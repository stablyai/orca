// @vitest-environment happy-dom
import { createPortal } from 'react-dom'
import { cleanup, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { PaneManager } from '@/lib/pane-manager/pane-manager'
import * as layout from './expanded-pane-layout'
import { PRE_ZOOM_FLEX_ATTRIBUTE } from '@/lib/pane-manager/pane-layout/pane-split-ratio'
import { isElementDisplayNone } from '@/lib/pane-manager/terminal-fit/pane-display-visibility'
import { stubCanvasMeasureText } from '@/test-support/monaco/canvas-measure-text-stub'
import { NativeChatPaneCover } from '../../chat/NativeChatPaneCover'
import { serializeTerminalLayout } from '../terminal-layout-dom-serialization'

type StyleSnapshots = Map<HTMLElement, { display: string; flex: string }>

const leafA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const leafB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const leafIdsByPaneId = new Map([
  [1, leafA],
  [2, leafB]
])

function createPane(leafId: string, flex: string): HTMLElement {
  const pane = document.createElement('div')
  pane.className = 'pane'
  pane.dataset.leafId = leafId
  pane.style.flex = flex
  return pane
}

function createDraggedSplit() {
  const root = document.createElement('div')
  const split = document.createElement('div')
  split.className = 'pane-split'
  const paneA = createPane(leafA, '0.8 1 0%')
  const paneB = createPane(leafB, '0.2 1 0%')
  split.append(paneA, paneB)
  root.append(split)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyExpandedLayoutTo reads only getPanes().id/.container.
  const manager = {
    getPanes: () => [
      { id: 1, container: paneA },
      { id: 2, container: paneB }
    ]
  } as unknown as PaneManager
  // Each call is one zoom layer with its own snapshots, like expand and activity isolation.
  const zoomFirstPane = (): StyleSnapshots => {
    const snapshots: StyleSnapshots = new Map()
    expect(
      layout.applyExpandedLayoutTo(1, {
        managerRef: { current: manager },
        containerRef: { current: root },
        expandedStyleSnapshotRef: { current: snapshots }
      })
    ).toBe(true)
    return snapshots
  }
  return { root, paneA, paneB, zoomFirstPane }
}

it('unzoom clears the root marker even after a reshape rewrapped the zoomed panes', () => {
  const { root, paneA, paneB, zoomFirstPane } = createDraggedSplit()
  const snapshots = zoomFirstPane()
  expect(root.hasAttribute('data-pane-zoomed')).toBe(true)

  // A layout update while zoomed replaces the split wrapper under the root.
  const rewrapped = document.createElement('div')
  rewrapped.append(paneA, paneB)
  root.replaceChildren(rewrapped)

  layout.restoreExpandedLayoutFrom(snapshots)
  expect(root.hasAttribute('data-pane-zoomed')).toBe(false)
  expect(paneA.hasAttribute('data-pane-zoomed')).toBe(false)
})

it('serializes the pre-zoom split ratio while a pane is expanded', () => {
  const { root, zoomFirstPane } = createDraggedSplit()
  zoomFirstPane()
  expect(serializeTerminalLayout(root, 1, 1, leafIdsByPaneId).root).toMatchObject({ ratio: 0.8 })
})

it('keeps the pre-zoom flex until the outer zoom layer is restored', () => {
  const { root, paneA, zoomFirstPane } = createDraggedSplit()
  const isolationSnapshots = zoomFirstPane()
  const expandSnapshots = zoomFirstPane()

  layout.restoreExpandedLayoutFrom(expandSnapshots)
  expect(serializeTerminalLayout(root, 1, 1, leafIdsByPaneId).root).toMatchObject({ ratio: 0.8 })

  layout.restoreExpandedLayoutFrom(isolationSnapshots)
  expect(paneA.style.flex).toBe('0.8 1 0%')
  expect(paneA.hasAttribute(PRE_ZOOM_FLEX_ATTRIBUTE)).toBe(false)
})

it('resumes a deferred covered pane only after its cover closes and sibling expansion collapses', () => {
  const noop = () => {}
  stubCanvasMeasureText()
  const ctx = document.createElement('canvas').getContext('2d')
  if (ctx) {
    ctx.clearRect = ctx.fillRect = noop
  }
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  const origRects = HTMLElement.prototype.getClientRects
  const noRects: DOMRectList = Object.assign([], { item: () => null })
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(function (this) {
    return isElementDisplayNone(this) ? noRects : origRects.call(this)
  })
  const root = document.body.appendChild(document.createElement('div'))
  const manager = new PaneManager(root, { linkOpenHint: () => '', terminalGpuAcceleration: 'off' })
  try {
    const paneA = manager.createInitialPane()
    const paneBId = manager.splitPane(paneA.id, 'vertical')?.id ?? 0
    const { toggleExpandPane } = layout.createExpandCollapseActions({
      expandedPaneIdRef: { current: null },
      expandedStyleSnapshotRef: { current: new Map() },
      containerRef: { current: root },
      managerRef: { current: manager },
      setExpandedPaneId: noop,
      setTabPaneExpanded: noop,
      pendingPaneSizeRefreshFrameIdsRef: { current: [] },
      tabId: 'tab-1',
      persistLayoutSnapshot: noop
    })
    const ready = () => Boolean(paneA.container.querySelector('.xterm-rows'))
    const deferred = () => manager.getRenderingDiagnostics()[0]?.webglAttachmentDeferred
    const cover = <NativeChatPaneCover pane={paneA}>{null}</NativeChatPaneCover>
    const { unmount } = render(createPortal(cover, paneA.container))
    manager.suspendRendering()
    manager.resumeRendering()
    expect([ready(), deferred()]).toEqual([false, true])
    toggleExpandPane(paneBId)
    toggleExpandPane(paneBId)
    vi.advanceTimersToNextFrame()
    expect([ready(), deferred()]).toEqual([false, true])
    toggleExpandPane(paneBId)
    unmount()
    // Mirrors useTerminalPaneGlobalEffects's wasVisible light resume on isChatViewMode flip.
    manager.resumeRendering('light')
    expect([ready(), deferred()]).toEqual([false, true])
    toggleExpandPane(paneBId)
    vi.advanceTimersToNextFrame()
    expect([ready(), deferred()]).toEqual([true, false])
  } finally {
    cleanup()
    manager.destroy()
    document.body.replaceChildren()
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})
