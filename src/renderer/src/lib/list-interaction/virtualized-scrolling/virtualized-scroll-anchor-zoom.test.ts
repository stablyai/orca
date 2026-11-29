// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { findVirtualizedDomScrollAnchor } from './virtualized-scroll-anchor-recording'
import { runVirtualizedScrollAnchorRestore } from './virtualized-scroll-anchor-restore'

// A list inside a sidebar zoomed to 125%: rects are viewport pixels, scrollTop is the list's own.
function zoomedList(rowTop: number): HTMLElement {
  const scroller = document.createElement('div')
  const row = document.createElement('div')
  row.dataset.key = 'a'
  scroller.append(row)
  document.body.append(scroller)
  Object.defineProperty(scroller, 'currentCSSZoom', { value: 1.25 })
  scroller.getBoundingClientRect = () => new DOMRect(0, 100, 200, 500)
  row.getBoundingClientRect = () => new DOMRect(0, rowTop, 200, 50)
  return scroller
}

const rows = {
  getItemElementKey: (element: HTMLElement) => element.dataset.key ?? null,
  itemElementSelector: '[data-key]',
  rowIndexByKey: new Map([['a', 0]])
}

it('records how far the top row is scrolled in the list’s own pixels', () => {
  const anchor = findVirtualizedDomScrollAnchor({ ...rows, scrollElement: zoomedList(75) })
  expect(anchor?.offset).toBe(20)
})

it('restores the anchor with a scroll in the list’s own pixels', () => {
  const scroller = zoomedList(150)
  runVirtualizedScrollAnchorRestore({
    ...rows,
    anchor: { key: 'a', offset: 10, scrollTop: 0 },
    el: scroller,
    pendingRestoreRef: { current: true },
    recordScrollAnchor: vi.fn(),
    scrollOffsetRef: { current: 0 },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mounted row lands the restore before the virtualizer is read.
    virtualizer: {} as never
  })
  expect(scroller.scrollTop).toBe(50)
})
