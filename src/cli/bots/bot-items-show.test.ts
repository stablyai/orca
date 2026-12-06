import { describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_ITEM_HANDLERS } from './bot-items'

function run(flags: Record<string, string>, owner: { botId: string; name: string | null }) {
  const calls: { method: string; params?: unknown }[] = []
  const call = vi.fn(async (method: string, params?: unknown) => {
    calls.push({ method, params })
    if (method === 'bots.list') {
      return {
        result: {
          bots: [
            { id: 'bot-a', name: 'Alpha' },
            { id: 'bot-b', name: 'Beta' }
          ],
          threadReplies: true
        }
      }
    }
    if (method === 'bots.items.show') {
      return { result: { item: { number: 7, owner }, events: [] } }
    }
    throw new Error(`Unexpected RPC ${method}`)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only flags, json and client.call.
  const context = {
    flags: new Map(Object.entries({ id: '7', ...flags })),
    client: { call },
    json: true
  } as unknown as HandlerContext
  return { done: BOT_ITEM_HANDLERS['bot item show']!(context), calls }
}

describe('orca bot item show --bot', () => {
  it('names the bot and passes its id to the host', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { done, calls } = run({ bot: 'Beta' }, { botId: 'bot-b', name: 'Beta' })
    await done
    expect(calls.find((call) => call.method === 'bots.items.show')?.params).toEqual(
      expect.objectContaining({ item: '7', botId: 'bot-b' })
    )
  })

  it('refuses an item that belongs to another bot', async () => {
    const { done } = run({ bot: 'Alpha' }, { botId: 'bot-b', name: 'Beta' })
    await expect(done).rejects.toThrow(/Item 7 belongs to Beta, not Alpha/)
  })

  it('does not look up a bot when --bot is omitted', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { done, calls } = run({}, { botId: 'bot-b', name: 'Beta' })
    await done
    expect(calls.some((call) => call.method === 'bots.list')).toBe(false)
    expect(calls.find((call) => call.method === 'bots.items.show')?.params).not.toHaveProperty(
      'botId'
    )
  })
})
