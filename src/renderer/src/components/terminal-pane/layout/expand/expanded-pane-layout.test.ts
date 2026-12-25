// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { applyExpandedLayoutTo, restoreExpandedLayoutFrom } from './expanded-pane-layout'
import { PRE_ZOOM_FLEX_ATTRIBUTE } from '@/lib/pane-manager/pane-layout/pane-split-ratio'
import { serializeTerminalLayout } from '@/lib/terminal/layout/terminal-layout-dom-serialization'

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
      applyExpandedLayoutTo(1, {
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

  restoreExpandedLayoutFrom(snapshots)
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

  restoreExpandedLayoutFrom(expandSnapshots)
  expect(serializeTerminalLayout(root, 1, 1, leafIdsByPaneId).root).toMatchObject({ ratio: 0.8 })

  restoreExpandedLayoutFrom(isolationSnapshots)
  expect(paneA.style.flex).toBe('0.8 1 0%')
  expect(paneA.hasAttribute(PRE_ZOOM_FLEX_ATTRIBUTE)).toBe(false)
})
