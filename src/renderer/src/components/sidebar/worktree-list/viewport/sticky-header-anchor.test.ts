// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import type { Virtualizer } from '@tanstack/react-virtual'
import { runVirtualizedScrollAnchorRestore } from '@/lib/list-interaction/virtualized-scrolling/virtualized-scroll-anchor-restore'
import { findVirtualizedDomScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/virtualized-scroll-anchor-recording'
import { getVirtualRowAnchorRect } from './sticky-header-anchor'
import { getVirtualRowKey } from './virtual-rows'

const HEADER_SIZE = 38
// Collapsed adjacent project headers: A pins over [187, 225), then B takes over.
const slots = [
  { key: 'A', index: 0, start: 187 },
  { key: 'B', index: 1, start: 225 },
  { key: 'C', index: 2, start: 263 }
].map((slot) => ({ ...slot, size: HEADER_SIZE, end: slot.start + HEADER_SIZE, lane: 0 }))

function rect(top: number, height: number): DOMRect {
  return DOMRect.fromRect({ x: 0, y: top, width: 200, height })
}

function createStickyList(initialScrollTop: number) {
  let scrollTop = initialScrollTop
  const el = document.createElement('div')
  const content = document.createElement('div')
  content.getBoundingClientRect = () => rect(-scrollTop, 2000)
  const rows = slots.map((slot) => {
    const row = document.createElement('div')
    row.setAttribute('data-worktree-virtual-row', '')
    row.setAttribute('data-worktree-virtual-row-key', slot.key)
    row.setAttribute('data-worktree-virtual-row-start', String(slot.start))
    row.setAttribute('data-worktree-virtual-row-size', String(slot.size))
    row.getBoundingClientRect = () =>
      // A pinned sticky header paints at the viewport edge, not at its slot.
      row.hasAttribute('data-worktree-sticky-header-active')
        ? rect(-1, 34)
        : rect(slot.start - scrollTop, HEADER_SIZE)
    return row
  })
  const syncPinned = (): void => {
    const pinned = slots.findLast((slot) => slot.start <= scrollTop)
    rows.forEach((row, index) =>
      row.toggleAttribute('data-worktree-sticky-header-active', slots[index] === pinned)
    )
  }
  Object.defineProperties(el, {
    scrollTop: {
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value
        syncPinned()
      }
    },
    scrollHeight: { get: () => 2000 },
    clientHeight: { get: () => 300 }
  })
  el.getBoundingClientRect = () => rect(0, 300)
  content.append(...rows)
  el.append(content)
  syncPinned()
  document.body.append(el)
  return el
}

const domOptions = {
  getItemElementKey: getVirtualRowKey,
  getItemElementRect: getVirtualRowAnchorRect,
  itemElementSelector: '[data-worktree-virtual-row]',
  rowIndexByKey: new Map(slots.map((slot) => [slot.key, slot.index]))
}

// #72095: a restore must not bounce between adjacent collapsed project headers.
describe('getVirtualRowAnchorRect with pinned sticky rows', () => {
  it('settles an anchor inside a pinned header instead of bouncing between adjacent headers', () => {
    const el = createStickyList(210)
    const pendingRestoreRef = { current: true }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: restore reads only getVirtualItems and scrollToIndex
    const virtualizer = {
      getVirtualItems: () => slots,
      scrollToIndex: () => {}
    } as unknown as Virtualizer<HTMLDivElement, HTMLDivElement>
    const anchor = { key: 'A', offset: 23, scrollTop: 210 }
    const offsets: number[] = []
    for (let pass = 0; pass < 4 && pendingRestoreRef.current; pass++) {
      runVirtualizedScrollAnchorRestore({
        ...domOptions,
        anchor,
        el,
        pendingRestoreRef,
        recordScrollAnchor: () => {},
        scrollOffsetRef: { current: el.scrollTop },
        virtualizer
      })
      offsets.push(el.scrollTop)
    }
    expect(offsets).toEqual([210])
    expect(pendingRestoreRef.current).toBe(false)
  })

  it('records a pinned header at its slot, not its painted position', () => {
    const el = createStickyList(210)
    expect(findVirtualizedDomScrollAnchor({ ...domOptions, scrollElement: el })).toMatchObject({
      key: 'A',
      offset: 23
    })
  })
})

// With the sidebar at 125%, slots stay in the list's own pixels while rects are viewport pixels.
it('records a pinned header at its slot inside a zoomed sidebar', () => {
  const zoom = 1.25
  const el = createStickyList(210)
  const [content] = el.children
  content.getBoundingClientRect = () => rect(-210 * zoom, 2000 * zoom)
  for (const node of [el, ...el.querySelectorAll('div')]) {
    Object.defineProperty(node, 'currentCSSZoom', { value: zoom })
  }
  expect(findVirtualizedDomScrollAnchor({ ...domOptions, scrollElement: el })).toMatchObject({
    key: 'A',
    offset: 23
  })
})
