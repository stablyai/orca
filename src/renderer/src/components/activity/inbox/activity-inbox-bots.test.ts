import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { HostAccessRequest } from '@/lib/bot-access-requests'

const snapshot = vi.hoisted(
  (): {
    count: number | null
    othersLast: number | null
    hostState: string | null
    bots: Bot[]
  } => ({
    count: 0,
    othersLast: null,
    hostState: 'live',
    bots: []
  })
)

vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => snapshot.bots,
  readBotHostState: () => snapshot.hostState,
  readBotItemsNeedingOwner: () => snapshot.count,
  readBotNeedsYouOthersLast: () => snapshot.othersLast,
  subscribeToBotChanges: () => () => {}
}))

const { botHasNewNeedingYou, isBotNeedsYouShownNow, nextAccessRequestExpiry } =
  await import('./activity-inbox')
const { noteBotItemsSeen, resetBotItemsSeenForTest } = await import('@/lib/bot-items-seen')

function bot(itemsSeen?: number): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields.
  return { id: 'b1', hostId: 'local', paused: false, itemsSeen } as unknown as Bot
}

beforeEach(() => {
  snapshot.count = 2
  snapshot.othersLast = 10
  snapshot.hostState = 'live'
  snapshot.bots = []
  resetBotItemsSeenForTest()
})

describe('botHasNewNeedingYou', () => {
  it("is new while someone else moved an item after the bot's seen mark", () => {
    expect(botHasNewNeedingYou(bot(9))).toBe(true)
    expect(botHasNewNeedingYou(bot(10))).toBe(false)
    // A new event on an item you'd seen shows it again, even with the count unchanged.
    snapshot.othersLast = 11
    expect(botHasNewNeedingYou(bot(10))).toBe(true)
  })

  it("clears at once on this window's own mark, before the bot list re-reads", () => {
    noteBotItemsSeen({ id: 'b1', hostId: 'local' }, 'e10')
    expect(botHasNewNeedingYou(bot(3))).toBe(false)
  })

  it('says nothing with nothing needing you, a paused bot, or an offline host', () => {
    snapshot.count = 0
    expect(botHasNewNeedingYou(bot())).toBe(false)
    snapshot.count = 2
    expect(botHasNewNeedingYou({ ...bot(), paused: true })).toBe(false)
    snapshot.hostState = 'offline'
    expect(botHasNewNeedingYou(bot())).toBe(false)
  })

  it("treats an older host's items as to-dos: new until they're answered", () => {
    snapshot.othersLast = null
    expect(botHasNewNeedingYou(bot(1_000))).toBe(true)
  })
})

describe('isBotNeedsYouShownNow', () => {
  it('is false for a paused bot or an offline host, reading the bot as it is now', () => {
    expect(isBotNeedsYouShownNow(bot())).toBe(true)
    // A kept row's copy of the bot is from before it was paused.
    snapshot.bots = [{ ...bot(), paused: true }]
    expect(isBotNeedsYouShownNow(bot())).toBe(false)
    snapshot.bots = []
    snapshot.hostState = 'offline'
    expect(isBotNeedsYouShownNow(bot())).toBe(false)
  })
})

describe('nextAccessRequestExpiry', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads only expiresAt.
  const request = (expiresAt: number) => ({ expiresAt }) as HostAccessRequest
  it('is the first expiry still ahead', () => {
    expect(nextAccessRequestExpiry([request(50), request(30), request(5)], 10)).toBe(30)
    expect(nextAccessRequestExpiry([request(5)], 10)).toBeNull()
  })
})
