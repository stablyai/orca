import { beforeEach, expect, it, vi } from 'vitest'
import type { BotShare } from '#shared/bots/sharing/bot-team-shares'
import { cardKindOf, cardSeenElsewhere, readCardsSeen, saveCardSeen } from './shared-bots-card-seen'

const saved = new Map<string, string>()
beforeEach(() => {
  saved.clear()
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value)
    }
  })
  return () => vi.unstubAllGlobals()
})

type News = 'new' | 'seen'
const shared: BotShare = { kind: 'invite', shareId: 's', email: 'ben@example.com', addedAt: 1 }
const owned = (news: News) => ({
  shares: [news === 'new' ? shared : { ...shared, ownerSawLevels: true as const }]
})
const membersOf = (levelsNews: News) => ({ shareViewer: { levelsNews } })
type Listed = ReturnType<typeof owned> | ReturnType<typeof membersOf>

/** What a start of the app shows as its computers answer one after another, each card closed `here` or not. */
function shownAs(lists: readonly (readonly Listed[])[], closesHere = false): string[] {
  const shown: string[] = []
  for (const bots of lists) {
    const kind = cardKindOf(bots, () => true)
    if (cardSeenElsewhere(bots, kind)) {
      saveCardSeen(kind)
    } else if (!readCardsSeen()[kind]) {
      shown.push(kind)
      if (closesHere) {
        saveCardSeen(kind)
      }
    }
  }
  return shown
}

it('shows an owner their card alone when their own bot is listed first', () => {
  const lists = [[owned('new')], [owned('new'), membersOf('new')]]
  expect(shownAs(lists, true)).toEqual(['owner'])
  expect(shownAs(lists)).toEqual([])
})

it('still shows the owner’s card once the Member’s was closed here before their own bot was listed', () => {
  const lists = [[membersOf('new')], [membersOf('new'), owned('new')]]
  expect(shownAs(lists, true)).toEqual(['member', 'owner'])
  expect(shownAs(lists)).toEqual([])
})

it('still shows the owner’s card when the Member’s was closed on another device', () => {
  const lists = [[membersOf('seen')], [membersOf('seen'), owned('new')]]
  expect(shownAs(lists, true)).toEqual(['owner'])
  // The bot with the mark is gone.
  expect(shownAs([[membersOf('new')]])).toEqual([])
})

it('keeps the Member’s card for later when the owner’s was closed on another device', () => {
  expect(shownAs([[owned('seen'), membersOf('new')]])).toEqual([])
  expect(readCardsSeen()).toEqual({ owner: true, member: false })
})

it('takes the one mark from before for both cards', () => {
  saved.set('orca.sharedBotsCardSeen.v1', 'all')
  expect(shownAs([[membersOf('new')], [owned('new')]])).toEqual([])
})
