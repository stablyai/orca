// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { applyExpandedLayoutTo, restoreExpandedLayoutFrom } from './expanded-pane-layout'
import { serializeTerminalLayout } from '../terminal-layout-dom-serialization'

it('unzoom clears the root marker even after a reshape rewrapped the zoomed panes', () => {
  const root = document.createElement('div')
  const split = document.createElement('div')
  const paneA = document.createElement('div')
  const paneB = document.createElement('div')
  split.append(paneA, paneB)
  root.append(split)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyExpandedLayoutTo reads only getPanes().id/.container.
  const manager = {
    getPanes: () => [
      { id: 1, container: paneA },
      { id: 2, container: paneB }
    ]
  } as unknown as PaneManager
  const snapshots = new Map<HTMLElement, { display: string; flex: string }>()

  expect(
    applyExpandedLayoutTo(1, {
      managerRef: { current: manager },
      containerRef: { current: root },
      expandedStyleSnapshotRef: { current: snapshots }
    })
  ).toBe(true)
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
  const root = document.createElement('div')
  const split = document.createElement('div')
  split.className = 'pane-split'
  const leafA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const leafB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const [paneA, paneB] = [leafA, leafB].map((leafId, index) => {
    const pane = document.createElement('div')
    pane.className = 'pane'
    pane.dataset.leafId = leafId
    pane.style.flex = index === 0 ? '0.8 1 0%' : '0.2 1 0%'
    return pane
  })
  split.append(paneA!, paneB!)
  root.append(split)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyExpandedLayoutTo reads only getPanes().id/.container.
  const manager = {
    getPanes: () => [
      { id: 1, container: paneA },
      { id: 2, container: paneB }
    ]
  } as unknown as PaneManager
  const snapshots = new Map<HTMLElement, { display: string; flex: string }>()
  expect(
    applyExpandedLayoutTo(1, {
      managerRef: { current: manager },
      containerRef: { current: root },
      expandedStyleSnapshotRef: { current: snapshots }
    })
  ).toBe(true)

  const leaves = new Map([
    [1, leafA],
    [2, leafB]
  ])
  expect(serializeTerminalLayout(root, 1, 1, leaves, snapshots).root).toMatchObject({ ratio: 0.8 })
})
