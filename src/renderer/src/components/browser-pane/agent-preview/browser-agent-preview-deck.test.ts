import { describe, expect, it } from 'vitest'
import {
  EMPTY_PREVIEW_DECK,
  PREVIEW_BUSY_MS,
  PREVIEW_LINGER_MS,
  PREVIEW_MAX_CARDS,
  applyPreviewActivity,
  bringPreviewCardToFront,
  cyclePreviewDeck,
  dismissPreviewCard,
  forgetPreviewPage,
  isPreviewCardBusy,
  nextPreviewReapAt,
  previewDeckPosition,
  reapPreviewDeck,
  togglePreviewDeckPinned,
  type PreviewDeck
} from './browser-agent-preview-deck'

// Back-to-front page order; the last id is the front card.
function order(deck: PreviewDeck): string[] {
  return deck.cards.map((c) => c.pageId)
}

function activate(deck: PreviewDeck, pageId: string, now: number): PreviewDeck {
  return applyPreviewActivity(deck, pageId, true, now, () => true)
}

function idle(deck: PreviewDeck, pageId: string, now: number): PreviewDeck {
  return applyPreviewActivity(deck, pageId, false, now, () => true)
}

describe('applyPreviewActivity: new pages', () => {
  it('puts the first and each later new page at the front', () => {
    const one = activate(EMPTY_PREVIEW_DECK, 'a', 0)
    expect(order(one)).toEqual(['a'])
    expect(one.cards[0]).toEqual({
      pageId: 'a',
      arrivalOrder: 0,
      active: true,
      lastActivityAt: 0,
      inactiveSince: null
    })
    expect(order(activate(one, 'b', 100))).toEqual(['a', 'b'])
  })

  it('keeps a manually chosen front card in place for 6s, then lets new pages take the front', () => {
    let deck = activate(activate(EMPTY_PREVIEW_DECK, 'a', 0), 'b', 100)
    deck = bringPreviewCardToFront(deck, 'a', 1_000)
    expect(order(deck)).toEqual(['b', 'a'])
    // Within the hold: the new page slides in right behind the chosen card.
    deck = activate(deck, 'c', 6_999)
    expect(order(deck)).toEqual(['b', 'c', 'a'])
    // At exactly 6s after the flip the hold has ended.
    deck = activate(deck, 'd', 7_000)
    expect(order(deck)).toEqual(['b', 'c', 'a', 'd'])
  })

  it('drops the oldest card once more than PREVIEW_MAX_CARDS pages arrive', () => {
    let deck = EMPTY_PREVIEW_DECK
    for (let i = 0; i <= PREVIEW_MAX_CARDS; i++) {
      deck = activate(deck, `p${i}`, i)
    }
    expect(deck.cards).toHaveLength(PREVIEW_MAX_CARDS)
    expect(order(deck)).not.toContain('p0')
    expect(order(deck)[0]).toBe('p1')
    expect(order(deck).at(-1)).toBe(`p${PREVIEW_MAX_CARDS}`)
  })
})

describe('applyPreviewActivity: existing back cards', () => {
  const base = activate(activate(EMPTY_PREVIEW_DECK, 'a', 0), 'b', 1_000)

  it('takes the front when the front card has gone quiet', () => {
    const now = 1_000 + PREVIEW_BUSY_MS
    const deck = activate(base, 'a', now)
    expect(order(deck)).toEqual(['b', 'a'])
    expect(deck.cards[1].lastActivityAt).toBe(now)
  })

  it('takes the front from an idle (inactive) front card', () => {
    const deck = activate(idle(base, 'b', 1_100), 'a', 1_200)
    expect(order(deck)).toEqual(['b', 'a'])
  })

  it('stays behind a busy front card but records its activity', () => {
    const now = 1_000 + PREVIEW_BUSY_MS - 1
    const deck = activate(base, 'a', now)
    expect(order(deck)).toEqual(['a', 'b'])
    expect(deck.cards[0]).toMatchObject({ active: true, lastActivityAt: now, inactiveSince: null })
  })

  it('stays behind a quiet front card the person flipped to within 6s', () => {
    const flipped = bringPreviewCardToFront(base, 'b', 10_000)
    expect(order(activate(flipped, 'a', 15_999))).toEqual(['a', 'b'])
    expect(order(activate(flipped, 'a', 16_000))).toEqual(['b', 'a'])
  })
})

describe('linger and reaping', () => {
  const lingering = idle(activate(EMPTY_PREVIEW_DECK, 'a', 0), 'a', 1_000)

  it('marks inactiveSince and removes the card only once the linger window elapses', () => {
    expect(lingering.cards[0]).toMatchObject({ active: false, inactiveSince: 1_000 })
    expect(nextPreviewReapAt(lingering)).toBe(1_000 + PREVIEW_LINGER_MS)
    expect(order(reapPreviewDeck(lingering, 1_000 + PREVIEW_LINGER_MS - 1))).toEqual(['a'])
    expect(order(reapPreviewDeck(lingering, 1_000 + PREVIEW_LINGER_MS))).toEqual([])
  })

  it('cancels removal when the page becomes active again before the window ends', () => {
    const revived = activate(lingering, 'a', 5_000)
    expect(revived.cards[0]).toMatchObject({ active: true, inactiveSince: null })
    expect(nextPreviewReapAt(revived)).toBeNull()
    expect(order(reapPreviewDeck(revived, 100_000))).toEqual(['a'])
  })

  it('schedules the earliest lingering card and ignores active ones', () => {
    let deck = activate(activate(EMPTY_PREVIEW_DECK, 'a', 0), 'b', 0)
    deck = activate(deck, 'c', 0)
    deck = idle(idle(deck, 'b', 3_000), 'a', 2_000)
    expect(nextPreviewReapAt(deck)).toBe(2_000 + PREVIEW_LINGER_MS)
    expect(nextPreviewReapAt(activate(EMPTY_PREVIEW_DECK, 'x', 0))).toBeNull()
    expect(nextPreviewReapAt(EMPTY_PREVIEW_DECK)).toBeNull()
  })

  it('keeps idle cards while pinned and restarts linger from the unpin time', () => {
    const pinned = togglePreviewDeckPinned(lingering, 1_500)
    expect(pinned.pinned).toBe(true)
    expect(nextPreviewReapAt(pinned)).toBeNull()
    expect(order(reapPreviewDeck(pinned, 1_000_000))).toEqual(['a'])
    const unpinned = togglePreviewDeckPinned(pinned, 50_000)
    expect(unpinned.pinned).toBe(false)
    expect(nextPreviewReapAt(unpinned)).toBe(50_000 + PREVIEW_LINGER_MS)
    expect(order(reapPreviewDeck(unpinned, 50_000 + PREVIEW_LINGER_MS - 1))).toEqual(['a'])
    expect(order(reapPreviewDeck(unpinned, 50_000 + PREVIEW_LINGER_MS))).toEqual([])
  })

  it('does not touch active cards when unpinning', () => {
    const deck = togglePreviewDeckPinned(
      togglePreviewDeckPinned(activate(EMPTY_PREVIEW_DECK, 'a', 0), 10),
      20
    )
    expect(deck.cards[0]).toMatchObject({ active: true, inactiveSince: null })
  })
})

describe('dismissPreviewCard', () => {
  it('hides an active page until the agent goes idle and comes back', () => {
    let deck = dismissPreviewCard(activate(EMPTY_PREVIEW_DECK, 'a', 0), 'a')
    expect(order(deck)).toEqual([])
    expect(deck.dismissed).toEqual(['a'])
    // The same busy run keeps reporting activity: it stays hidden.
    expect(activate(deck, 'a', 500)).toBe(deck)
    deck = idle(deck, 'a', 1_000)
    expect(deck.dismissed).toEqual([])
    expect(order(deck)).toEqual([])
    deck = activate(deck, 'a', 2_000)
    expect(order(deck)).toEqual(['a'])
  })

  it('removes an idle card without marking it dismissed', () => {
    const deck = dismissPreviewCard(idle(activate(EMPTY_PREVIEW_DECK, 'a', 0), 'a', 100), 'a')
    expect(order(deck)).toEqual([])
    expect(deck.dismissed).toEqual([])
    expect(order(activate(deck, 'a', 200))).toEqual(['a'])
  })

  it('ignores unknown pages', () => {
    const deck = activate(EMPTY_PREVIEW_DECK, 'a', 0)
    expect(dismissPreviewCard(deck, 'zzz')).toBe(deck)
  })
})

describe('cycle, forget and busy', () => {
  it('rotates the front card to the back so every page takes a turn', () => {
    let deck = activate(activate(activate(EMPTY_PREVIEW_DECK, 'a', 0), 'b', 1), 'c', 2)
    deck = cyclePreviewDeck(deck, 100)
    expect(order(deck)).toEqual(['c', 'a', 'b'])
    expect(deck.lastManualFlipAt).toBe(100)
    deck = cyclePreviewDeck(deck, 200)
    expect(order(deck)).toEqual(['b', 'c', 'a'])
    expect(order(cyclePreviewDeck(deck, 300))).toEqual(['a', 'b', 'c'])
    const single = activate(EMPTY_PREVIEW_DECK, 'a', 0)
    expect(cyclePreviewDeck(single, 10)).toBe(single)
  })

  it('cycles only among shown cards, so a page on screen never stalls the rotation', () => {
    const deck = activate(activate(activate(EMPTY_PREVIEW_DECK, 'x', 0), 'y', 1), 'z', 2)
    const shown = (id: string): boolean => id !== 'z'
    const once = cyclePreviewDeck(deck, 100, shown)
    expect(order(once).findLast(shown)).toBe('x')
    const twice = cyclePreviewDeck(once, 200, shown)
    expect(order(twice).findLast(shown)).toBe('y')
  })

  it('holds and promotes the visible PiP card rather than the page already on screen', () => {
    const shown = (id: string): boolean => id !== 'on-screen'
    let deck = activate(activate(activate(EMPTY_PREVIEW_DECK, 'a', 0), 'b', 0), 'on-screen', 0)
    deck = cyclePreviewDeck(deck, 100, shown)
    deck = applyPreviewActivity(deck, 'new', true, 200, shown)
    expect(order(deck).filter(shown)).toEqual(['b', 'new', 'a'])

    deck = applyPreviewActivity(deck, 'on-screen', true, 6_200, shown)
    deck = applyPreviewActivity(deck, 'b', true, 6_300, shown)
    expect(order(deck).filter(shown)).toEqual(['new', 'a', 'b'])
  })

  it('numbers simultaneous arrivals distinctly even after a manual reorder', () => {
    let deck = activate(activate(activate(EMPTY_PREVIEW_DECK, 'a', 0), 'b', 0), 'c', 0)
    expect(previewDeckPosition(deck.cards)).toBe('3/3')
    deck = bringPreviewCardToFront(deck, 'a', 10)
    expect(previewDeckPosition(deck.cards)).toBe('1/3')
    expect(previewDeckPosition(activate(EMPTY_PREVIEW_DECK, 'a', 0).cards)).toBeNull()
    // A returning card keeps its arrival rank.
    deck = activate(deck, 'b', 20_000)
    expect(deck.cards.find((c) => c.pageId === 'b')?.arrivalOrder).toBe(1)
  })

  it('forgets a closed page: card and dismissal both go', () => {
    let deck = activate(activate(EMPTY_PREVIEW_DECK, 'a', 0), 'b', 1)
    deck = dismissPreviewCard(deck, 'a')
    deck = forgetPreviewPage(deck, 'a')
    expect(deck.dismissed).toEqual([])
    deck = forgetPreviewPage(deck, 'b')
    expect(order(deck)).toEqual([])
    expect(forgetPreviewPage(deck, 'b')).toBe(deck)
    // After forgetting, a dismissed page shows again on its next activity.
    expect(order(activate(deck, 'a', 5))).toEqual(['a'])
  })

  it('counts a card busy only while active and within PREVIEW_BUSY_MS', () => {
    const card = {
      pageId: 'a',
      arrivalOrder: 0,
      active: true,
      lastActivityAt: 1_000,
      inactiveSince: null
    }
    expect(isPreviewCardBusy(card, 1_000)).toBe(true)
    expect(isPreviewCardBusy(card, 1_000 + PREVIEW_BUSY_MS - 1)).toBe(true)
    expect(isPreviewCardBusy(card, 1_000 + PREVIEW_BUSY_MS)).toBe(false)
    expect(isPreviewCardBusy({ ...card, active: false, inactiveSince: 1_000 }, 1_000)).toBe(false)
  })
})
