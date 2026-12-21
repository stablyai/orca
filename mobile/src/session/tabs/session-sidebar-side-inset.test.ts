import { describe, expect, it } from 'vitest'
import { sessionSidebarSidePadding } from './session-sidebar-side-inset'

describe('sessionSidebarSidePadding', () => {
  it('returns null when SideSafeArea already pads both sides (phones, tablets, non-released Duo)', () => {
    expect(
      sessionSidebarSidePadding({
        releasedSideInset: null,
        docked: false,
        sidebarPeek: 80
      })
    ).toBeNull()
    expect(
      sessionSidebarSidePadding({
        releasedSideInset: null,
        docked: true,
        sidebarPeek: 80
      })
    ).toBeNull()
    expect(
      sessionSidebarSidePadding({
        releasedSideInset: { side: 'right', width: 0 },
        docked: false,
        sidebarPeek: 80
      })
    ).toBeNull()
  })

  it('pads the right side by the released Duo status column on folded and unfolded sessions', () => {
    expect(
      sessionSidebarSidePadding({
        releasedSideInset: { side: 'right', width: 84 },
        docked: false,
        sidebarPeek: 80
      })
    ).toEqual({ paddingRight: 84 })
    expect(
      sessionSidebarSidePadding({
        releasedSideInset: { side: 'right', width: 84 },
        docked: true,
        sidebarPeek: 80
      })
    ).toEqual({ paddingRight: 84 })
  })

  it('only pads left-side overflow past SIDEBAR_PEEK when rotated', () => {
    expect(
      sessionSidebarSidePadding({
        releasedSideInset: { side: 'left', width: 84 },
        docked: false,
        sidebarPeek: 80
      })
    ).toEqual({ paddingLeft: 4 })
    expect(
      sessionSidebarSidePadding({
        releasedSideInset: { side: 'left', width: 72 },
        docked: false,
        sidebarPeek: 80
      })
    ).toBeNull()
    expect(
      sessionSidebarSidePadding({
        releasedSideInset: { side: 'left', width: 84 },
        docked: true,
        sidebarPeek: 80
      })
    ).toBeNull()
  })
})
