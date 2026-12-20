import { expect, it } from 'vitest'
import {
  computeSidebarRevealScrollY,
  isSidebarHeaderScrolled,
  SIDEBAR_SCROLL_HAIRLINE_THRESHOLD
} from './mobile-session-sidebar-scroll'

it('keeps the sticky header borderless at rest and reveals the hairline only past the scroll threshold', () => {
  expect(isSidebarHeaderScrolled(-12)).toBe(false)
  expect(isSidebarHeaderScrolled(0)).toBe(false)
  expect(isSidebarHeaderScrolled(SIDEBAR_SCROLL_HAIRLINE_THRESHOLD)).toBe(false)
  expect(isSidebarHeaderScrolled(SIDEBAR_SCROLL_HAIRLINE_THRESHOLD + 0.5)).toBe(true)
  expect(isSidebarHeaderScrolled(420)).toBe(true)
})

it('reveals deep active tabs one-third below the pinned header without shifting already-visible rows', () => {
  expect(
    computeSidebarRevealScrollY({ rowY: 0, rowHeight: 44, viewportHeight: 0, coveredBottom: 104 })
  ).toBeNull()
  expect(
    computeSidebarRevealScrollY({
      rowY: 120,
      rowHeight: 44,
      viewportHeight: 600,
      coveredBottom: 104
    })
  ).toBeNull()
  expect(
    computeSidebarRevealScrollY({
      rowY: 1200,
      rowHeight: 44,
      viewportHeight: 600,
      coveredBottom: 104
    })
  ).toBe(1000)
  expect(
    computeSidebarRevealScrollY({
      rowY: 460,
      rowHeight: 44,
      viewportHeight: 540,
      coveredBottom: 104
    })
  ).toBe(280)
})
