// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import type * as BotHosts from '@/lib/bot-hosts'
import type * as RouteBotOpen from '@/lib/workspace/ownership/route-bot-open'

const mocks = vi.hoisted(() => ({
  callBotRpc: vi.fn(),
  routeBotOpen: vi.fn(() => true)
}))

vi.mock('@/lib/bot-hosts', async (importOriginal) => {
  const actual = await importOriginal<typeof BotHosts>()
  return { ...actual, callBotRpc: mocks.callBotRpc }
})
vi.mock('@/lib/workspace/ownership/route-bot-open', async (importOriginal) => {
  const actual = await importOriginal<typeof RouteBotOpen>()
  return { ...actual, routeBotOpen: mocks.routeBotOpen }
})

import { openBotItemUid } from './bot-item-open'

describe('openBotItemUid', () => {
  beforeEach(() => {
    mocks.callBotRpc.mockReset()
    mocks.routeBotOpen.mockReset().mockReturnValue(true)
  })
  afterEach(() => publishBots([]))

  it('resolves the owning bot via bots.items.owner.show before routing a UID open to another window', async () => {
    const botA = makeTestBot({ id: 'bot-a', folderWorkspaceId: 'folder-a' })
    const botB = makeTestBot({ id: 'bot-b', folderWorkspaceId: 'folder-b' })
    publishBots([botA, botB])
    mocks.callBotRpc.mockResolvedValueOnce({
      item: { uid: 'item-uid-b', owner: { botId: botB.id } }
    })

    const outcome = await openBotItemUid({ bot: botA, group: false }, 'item-uid-b', () => true)

    expect(outcome).toBe('opened')
    expect(mocks.callBotRpc).toHaveBeenCalledWith(botA, 'bots.items.owner.show', {
      item: 'item-uid-b',
      newest: true
    })
    expect(mocks.routeBotOpen).toHaveBeenCalledTimes(1)
    expect(mocks.routeBotOpen).toHaveBeenCalledWith(botB, { kind: 'item', uid: 'item-uid-b' })
  })
})
