import { describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_HANDLERS } from './bot'

function contextFor(flags: Record<string, string | boolean>, result: unknown) {
  const sent: { method: string; params: unknown }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only json, flags and client.call.
  const context = {
    json: true,
    flags: new Map<string, string | boolean>(Object.entries(flags)),
    client: {
      call: async (method: string, params: unknown) => {
        sent.push({ method, params })
        return { ok: true, result }
      }
    }
  } as unknown as HandlerContext
  return { context, sent }
}

describe('orca bot chats --idle-since', () => {
  it('sends the age as milliseconds', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      const { context, sent } = contextFor({ 'idle-since': '1d' }, { bot: 'b', chats: [] })
      await BOT_HANDLERS['bot chats']!(context)
      expect(sent).toEqual([
        { method: 'bots.chats', params: expect.objectContaining({ idleSinceMs: 86_400_000 }) }
      ])
    } finally {
      log.mockRestore()
    }
  })

  it('sends no age when the flag is absent and refuses one it cannot read', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      const plain = contextFor({}, { bot: 'b', chats: [] })
      await BOT_HANDLERS['bot chats']!(plain.context)
      expect(plain.sent[0]!.params).not.toHaveProperty('idleSinceMs')

      const bad = contextFor({ 'idle-since': 'soon' }, { bot: 'b', chats: [] })
      await expect(BOT_HANDLERS['bot chats']!(bad.context)).rejects.toThrow(/takes an age/)
      expect(bad.sent).toEqual([])
    } finally {
      log.mockRestore()
    }
  })
})

describe('orca bot chat close', () => {
  it('sends the chat id and --force to bots.chat.close', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      const { context, sent } = contextFor(
        { chat: 'chat:abc', force: true, bot: 'ranger' },
        { bot: 'ranger', chatId: 'abc', title: 'T', closed: true }
      )
      await BOT_HANDLERS['bot chat close']!(context)
      expect(sent).toEqual([
        {
          method: 'bots.chat.close',
          params: expect.objectContaining({ chatId: 'chat:abc', bot: 'ranger', force: true })
        }
      ])
    } finally {
      log.mockRestore()
    }
  })

  it('needs a chat id', async () => {
    const { context, sent } = contextFor({}, null)
    await expect(BOT_HANDLERS['bot chat close']!(context)).rejects.toThrow(/Missing <chat-id>/)
    expect(sent).toEqual([])
  })
})
