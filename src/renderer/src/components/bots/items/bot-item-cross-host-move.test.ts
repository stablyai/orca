import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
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

    const sourceBot = {
      id: 'bot-src',
      name: 'Studio Bot',
      hostId: LOCAL_EXECUTION_HOST_ID
    } as unknown as Bot
    const targetBot = {
      id: 'bot-dst',
      name: 'HA Bot',
      hostId: 'runtime:env-ha'
    } as unknown as Bot
    const item = {
      uid: 'src-uid',
      number: 12,
      title: 'Check sensors',
      description: 'Verify motion alerts.',
      doneMeans: 'All sensors reporting.',
      status: 'working'
    } as unknown as BotItem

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
