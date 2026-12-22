import { describe, expect, it } from 'vitest'
import { getWorktreeCardFrameGeometry, isCompactSidebarCard } from './worktree-card-frame-geometry'
import {
  COMPACT_CARD_LEADING_ICON_INSET,
  COMPACT_CARD_TITLE_COLUMN_INSET,
  NEW_CARD_MIN_CONTENT_INSET,
  PROJECT_GROUP_HEADER_BASE_PADDING,
  WORKTREE_CARD_SURFACE_LEFT_INSET
} from '../../worktree-list/rows/indentation'

describe('getWorktreeCardFrameGeometry compact density alignment', () => {
  it('aligns grouped depth-0 v2 cards with and without leading icons to the project header columns', () => {
    const withIcon = getWorktreeCardFrameGeometry({
      flushSurface: true,
      contentIndent: 13,
      statusLane: false,
      newCardStyle: true,
      compactDensity: true,
      leadingIcon: true
    })
    const withoutIcon = getWorktreeCardFrameGeometry({
      flushSurface: true,
      contentIndent: 13,
      statusLane: false,
      newCardStyle: true,
      compactDensity: true,
      leadingIcon: false
    })

    expect(withIcon.cardStyle).toEqual({ paddingLeft: `${COMPACT_CARD_LEADING_ICON_INSET}px` })
    expect(WORKTREE_CARD_SURFACE_LEFT_INSET + COMPACT_CARD_LEADING_ICON_INSET).toBe(
      PROJECT_GROUP_HEADER_BASE_PADDING
    )
    expect(withoutIcon.cardStyle).toEqual({ paddingLeft: `${COMPACT_CARD_TITLE_COLUMN_INSET}px` })
    // 10px header padding + 16px icon + 6px gap = 32px title column
    expect(WORKTREE_CARD_SURFACE_LEFT_INSET + COMPACT_CARD_TITLE_COLUMN_INSET).toBe(32)
  })

  it('preserves nested child worktree indentation when contentIndent is 0', () => {
    const nestedChild = getWorktreeCardFrameGeometry({
      flushSurface: true,
      contentIndent: 0,
      statusLane: false,
      newCardStyle: true,
      compactDensity: true,
      leadingIcon: false
    })
    expect(nestedChild.cardStyle).toEqual({ paddingLeft: `${NEW_CARD_MIN_CONTENT_INSET}px` })
  })

  it('restricts compact density strictly to Projects sidebar cards, excluding Bots and right-sidebar affiliate lists', () => {
    const enabled = { compactSidebarDensity: true }
    expect(
      isCompactSidebarCard({ compactLine: false, affiliateListMode: false, settings: enabled })
    ).toBe(true)
    expect(
      isCompactSidebarCard({ compactLine: true, affiliateListMode: false, settings: enabled })
    ).toBe(false)
    expect(
      isCompactSidebarCard({ compactLine: false, affiliateListMode: true, settings: enabled })
    ).toBe(false)
    expect(
      isCompactSidebarCard({
        compactLine: false,
        affiliateListMode: false,
        settings: { compactSidebarDensity: false }
      })
    ).toBe(false)
  })
})
