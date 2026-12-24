import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

const mocks = vi.hoisted(() => ({
  callBotRpc: vi.fn(),
  createBotItem: vi.fn()
}))

vi.mock('@/lib/bot-hosts', () => ({
  callBotRpc: mocks.callBotRpc
}))

vi.mock('./bot-item-owner-writes', () => ({
  createBotItem: mocks.createBotItem
}))

import { moveBotItemAcrossHosts } from './bot-item-cross-host-move'

describe('moveBotItemAcrossHosts', () => {
  it('creates on destination host with back-reference and cancels source with forward-reference', async () => {
    mocks.callBotRpc.mockReset().mockResolvedValue({ items: [] })
    mocks.createBotItem.mockReset().mockResolvedValue({
      item: { uid: 'new-uid', number: 42 },
      eventId: 'e1',
      woke: true
    })

    const sourceBot = makeTestBot({
      id: 'bot-src',
      name: 'Studio Bot',
      hostId: LOCAL_EXECUTION_HOST_ID
    })
    const targetBot = stampBotHost(
      'runtime:env-ha',
      makeTestBot({
        id: 'bot-dst',
        name: 'HA Bot'
      })
    )
    const item = makeTestBotItem(12, {
      uid: 'src-uid',
      title: 'Check sensors',
      description: 'Verify motion alerts.',
      doneMeans: 'All sensors reporting.',
      status: 'working'
    })

    const result = await moveBotItemAcrossHosts({
      sourceBot,
      sourceHostLabel: 'Mac Studio',
      targetBot,
      targetHostLabel: 'orca-ha',
      item
    })

    expect(result.item.number).toBe(42)
    expect(mocks.createBotItem).toHaveBeenCalledWith(targetBot, {
      title: 'Check sensors',
      description: 'Verify motion alerts.\n\nMoved from Studio Bot on Mac Studio (#12).',
      doneMeans: 'All sensors reporting.',
      status: 'working',
      startImmediately: true
    })
    expect(mocks.callBotRpc).toHaveBeenCalledWith(sourceBot, 'bots.items.owner.status', {
      botId: 'bot-src',
      items: ['src-uid'],
      status: 'canceled',
      reason: 'Moved to HA Bot on orca-ha (#42).'
    })
  })
})
