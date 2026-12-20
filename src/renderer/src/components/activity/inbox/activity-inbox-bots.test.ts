import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

const snapshot = vi.hoisted(
  (): {
    count: number | null
    othersLast: number | null
    hostState: string | null
    bots: Bot[]
    sharedHosts: Set<string>
  } => ({
    count: 0,
    othersLast: null,
    hostState: 'live',
    bots: [],
    sharedHosts: new Set()
  })
)

vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => snapshot.bots,
  readBotHostState: () => snapshot.hostState,
  readBotItemsNeedingOwner: () => snapshot.count,
  readBotNeedsYouOthersLast: () => snapshot.othersLast,
  subscribeToBotChanges: () => () => {}
}))

vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({
  isSharedBotHost: (hostId: string) => snapshot.sharedHosts.has(hostId)
}))

const {
  botHasNewNeedingYou,
  hasActivityInboxBotAttention,
  isLiveAccessRequest,
  nextAccessRequestExpiry,
  readActivityInboxBotKeys,
  readActivityInboxBots
} = await import('./activity-inbox')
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
  snapshot.sharedHosts = new Set()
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

describe('nextAccessRequestExpiry', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads only expiresAt.
  const request = (expiresAt: number) => ({ expiresAt }) as HostAccessRequest
  it('is the first expiry still ahead', () => {
    expect(nextAccessRequestExpiry([request(50), request(30), request(5)], 10)).toBe(30)
    expect(nextAccessRequestExpiry([request(5)], 10)).toBeNull()
  })
})

describe('botsVisibleHostIds filtering', () => {
  const hostA = toRuntimeExecutionHostId('env_a')
  const hostB = toRuntimeExecutionHostId('env_b')
  const sharedHost = toRuntimeExecutionHostId('env_shared')
  const makeBot = (id: string, hostId: ExecutionHostId): Bot => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: filters and counters read only these Bot fields.
    return { id, hostId, paused: false, itemsSeen: 1 } as unknown as Bot
  }
  const makeRequest = (botId: string, hostId: ExecutionHostId): HostAccessRequest => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: isLiveAccessRequest reads only these fields.
    return { requestId: `${botId}-req`, botId, hostId, expiresAt: 1000 } as HostAccessRequest
  }

  it('excludes hidden paired hosts while keeping visible hosts, null=all, and shared hosts', () => {
    snapshot.bots = [makeBot('bA', hostA), makeBot('bB', hostB), makeBot('bS', sharedHost)]
    snapshot.sharedHosts.add(sharedHost)

    expect(readActivityInboxBots(true, null).map(({ bot }) => bot.id)).toEqual(['bA', 'bB', 'bS'])
    expect(readActivityInboxBots(true, [hostA]).map(({ bot }) => bot.id)).toEqual(['bA', 'bS'])
    expect(readActivityInboxBotKeys(true, [hostA])).toBe(
      `${hostA}\u0000bA\u0001${sharedHost}\u0000bS`
    )

    expect(hasActivityInboxBotAttention(true, [hostA])).toBe(true)
    snapshot.bots = [makeBot('bB', hostB)]
    expect(hasActivityInboxBotAttention(true, [hostA])).toBe(false)
    expect(hasActivityInboxBotAttention(true, null)).toBe(true)

    snapshot.bots = [makeBot('bA', hostA), makeBot('bB', hostB), makeBot('bS', sharedHost)]
    expect(isLiveAccessRequest(makeRequest('bB', hostB), 100, [hostA])).toBe(false)
    expect(isLiveAccessRequest(makeRequest('bA', hostA), 100, [hostA])).toBe(true)
    expect(isLiveAccessRequest(makeRequest('bS', sharedHost), 100, [hostA])).toBe(true)
    expect(isLiveAccessRequest(makeRequest('bB', hostB), 100, null)).toBe(true)
  })
})
