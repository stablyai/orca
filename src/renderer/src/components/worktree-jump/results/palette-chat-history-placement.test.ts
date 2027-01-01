import { describe, expect, it } from 'vitest'
import type { ExtraPaletteItem } from '../worktree-jump-palette-model'
import { createChatHistoryPaint, placeChatHistory } from './palette-chat-history-placement'

const exactRank = {
  destination: 1,
  recovery: 0,
  wordMatch: 0,
  coverage: 0,
  containerOnlyTokenCount: 0,
  recoveryTokenCount: 0,
  strength: 0,
  placement: 0
}
const chat = (id: string): ExtraPaletteItem => ({
  id,
  type: 'extra',
  sourceId: 'chat-history',
  result: {
    id,
    title: id,
    titleRanges: [],
    rank: id === 'exact' ? exactRank : null,
    qualityClass: id === 'exact' ? 'exact-visible' : 'fuzzy-evidence',
    lastActiveAt: null,
    order: 0,
    onSelect: () => {}
  }
})
/** Paints `first` for one search, then lists `next` for the same search. */
const arrive = (first: string[], next: string[], slotMayGrow: boolean) => {
  const paint = createChatHistoryPaint()
  const search = {}
  const place = (ids: string[]) =>
    placeChatHistory(
      {
        search,
        paint,
        items: ids.map(chat),
        count: ids.length,
        expanded: 0,
        messages: 'off',
        hasMore: false
      },
      { sections: 2, hasOtherMatches: false, bestQualityRank: 2, hasSectionBelow: false }
    )
  paint.record({ ...place(first), search, expanded: 0, slotMayGrow })
  const late = place(next)
  return { ...late, rows: [late.slot, late.end].map((part) => part.visible.map((row) => row.id)) }
}

// Enter opens the selected row, so a name arriving between looking and pressing must not move it.
describe('names that arrive after the list was painted', () => {
  it('keeps the fourth row but stops growing as names arrive one at a time', () => {
    const paint = createChatHistoryPaint()
    const search = {}
    const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(chat)
    for (let count = 3; count <= rows.length; count++) {
      const placed = placeChatHistory(
        {
          search,
          paint,
          items: rows.slice(0, count),
          count,
          expanded: 0,
          messages: 'off' as const,
          hasMore: false
        },
        { sections: 2, hasOtherMatches: false, bestQualityRank: 2, hasSectionBelow: false }
      )
      paint.record({ ...placed, search, expanded: 0, slotMayGrow: true })
    }
    expect(paint.read(search)?.slot).toMatchObject({ visible: rows.slice(0, 4), overflowCount: 3 })
  })

  it('leaves room for Bots even when no workspaces or tabs match', () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f'].map(chat)
    const results = {
      search: {},
      paint: createChatHistoryPaint(),
      items,
      count: 6,
      expanded: 0,
      messages: 'off' as const,
      hasMore: false
    }
    const live = {
      sections: 0,
      bestQualityRank: Infinity,
      hasSectionBelow: false,
      hasOtherMatches: true
    }
    expect(placeChatHistory(results, live).slot.visible).toEqual(items.slice(0, 3))
    expect(placeChatHistory(results, { ...live, hasOtherMatches: false }).slot.visible).toEqual(
      items
    )
  })

  it('go to the end of the list when the selection is below the chats', () => {
    const late = arrive(['a'], ['a', 'b'], false)
    expect(late.rows).toEqual([['a'], ['b']])
    expect(late.slot.overflowCount).toBe(0)
  })

  it('never move a section, whatever was painted first', () => {
    expect(arrive(['exact'], ['exact'], true)).toMatchObject({
      slot: { leads: true },
      leadingPreview: 3,
      hasExactName: true
    })
    const afterNone = arrive([], ['exact'], true)
    expect(afterNone.rows).toEqual([['exact'], []])
    expect(afterNone).toMatchObject({ slot: { leads: false }, leadingPreview: 6 })
    expect(arrive(['weak'], ['weak', 'exact'], true)).toMatchObject({
      slot: { leads: false },
      hasExactName: false
    })
  })

  it('leave a full section and its "See more" row as they are', () => {
    const late = arrive(['a', 'b', 'c', 'd', 'e'], ['a', 'b', 'c', 'd', 'e', 'f'], false)
    expect(late.rows).toEqual([['a', 'b', 'c'], []])
    expect(late.slot.overflowCount).toBe(3)
  })

  it('show the only row that would be left over, where it belongs', () => {
    const inSlot = arrive(['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'd'], false)
    expect(inSlot.rows).toEqual([['a', 'b', 'c', 'd'], []])
    expect(inSlot.slot.overflowCount).toBe(0)
    const atEnd = arrive(['a', 'b', 'c'], ['a', 'b', 'c', 'd'], false)
    expect(atEnd.rows).toEqual([['a', 'b', 'c'], ['d']])
    expect(atEnd.end.overflowCount).toBe(0)
  })

  it('add a match in messages without moving a selected "See more"', () => {
    const paint = createChatHistoryPaint()
    const search = {}
    const inMessages = {
      ...chat('m'),
      chat: {
        id: 'm',
        hostId: 'local' as const,
        sessionId: 'm',
        workspaceId: 'w',
        name: 'm',
        updatedAt: 0,
        excerpt: 'words'
      }
    }
    const names = ['a', 'b', 'c', 'd'].map(chat)
    const place = (messages: 'waiting' | 'settled', items: ExtraPaletteItem[]) =>
      placeChatHistory(
        { search, paint, items, count: items.length, expanded: 0, messages, hasMore: false },
        { sections: 2, hasOtherMatches: false, bestQualityRank: 2, hasSectionBelow: false }
      )
    const first = place('waiting', names)
    expect(first.slot).toMatchObject({ visible: names.slice(0, 2), overflowCount: 2 })
    paint.record({ ...first, search, expanded: 0, slotMayGrow: false })
    const late = place('settled', [...names, inMessages])
    expect(late.slot).toMatchObject({ visible: names.slice(0, 2), overflowCount: 2 })
    expect(late.end.visible).toEqual([inMessages])
  })
})
