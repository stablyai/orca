import { describe, expect, it } from 'vitest'
import type { ExtraPaletteItem } from '../worktree-jump-palette-model'
import { placeChatHistory, type PaintedChatHistory } from './palette-chat-history-placement'

const chat = (id: string): ExtraPaletteItem => ({
  id,
  type: 'extra',
  sourceId: 'chat-history',
  result: {
    id,
    title: id,
    titleRanges: [],
    rank: null,
    qualityClass: 'exact-visible',
    lastActiveAt: null,
    order: 0,
    onSelect: () => {}
  }
})
const place = (ids: string[], painted: PaintedChatHistory | null) => {
  const placed = placeChatHistory(
    { items: ids.map(chat), count: ids.length, expanded: 0 },
    painted,
    { sections: 2, bestQualityRank: 2 }
  )
  return { ...placed, rows: [placed.slot, placed.end].map((part) => part.visible.map((r) => r.id)) }
}
const paint = (ids: string[], slotIsBelowSelection: boolean): PaintedChatHistory => ({
  ...place(ids, null),
  search: {},
  late: ids.length === 0,
  expanded: 0,
  slotIsBelowSelection
})

// Enter opens the selected row, so a name arriving between looking and pressing must not move it.
describe('names that arrive after the list was painted', () => {
  it('go to the end of the list when the selection is below the chats', () => {
    const late = place(['a', 'b'], paint(['a'], false))
    expect(late.rows).toEqual([['a'], ['b']])
    expect(late.slot.overflowCount).toBe(0)
  })

  it('never lead, or take rows from the sections above, once the list was painted without them', () => {
    expect(place(['a'], null)).toMatchObject({ slot: { leads: true }, leadingPreview: 3 })
    const late = place(['a'], paint([], true))
    expect(late.rows).toEqual([['a'], []])
    expect(late).toMatchObject({ slot: { leads: false }, leadingPreview: 6 })
  })

  it('leave a full section and its "See more" row as they are', () => {
    const late = place(['a', 'b', 'c', 'd', 'e'], paint(['a', 'b', 'c', 'd'], false))
    expect(late.rows).toEqual([['a', 'b', 'c'], []])
    expect(late.slot.overflowCount).toBe(2)
  })
})
