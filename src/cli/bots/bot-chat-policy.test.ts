import { describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_CHAT_POLICY_HANDLERS } from './bot-chat-policy'

function run(flags: Record<string, string | boolean>) {
  const sent: { method: string; params: unknown }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only json, flags and client.call.
  const context = {
    json: true,
    flags: new Map<string, string | boolean>(Object.entries(flags)),
    client: {
      call: async (method: string, params: unknown) => {
        sent.push({ method, params })
        return { ok: true, result: { change: 'x' } }
      }
    }
  } as unknown as HandlerContext
  return { context, sent }
}

const handler = BOT_CHAT_POLICY_HANDLERS['bot chat-policy set']!

describe('orca bot chat-policy set', () => {
  it('sends auto-close and idle minutes', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      const { context, sent } = run({ 'auto-close': 'off', 'idle-shutdown': '45' })
      await handler(context)
      expect(sent).toEqual([
        {
          method: 'bots.chatPolicy.set',
          params: expect.objectContaining({ autoClose: 'off', idleStopMinutes: 45 })
        }
      ])
    } finally {
      log.mockRestore()
    }
  })

  it('maps off to 0 and default to null', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      const off = run({ 'idle-shutdown': 'off' })
      await handler(off.context)
      expect(off.sent[0]!.params).toMatchObject({ idleStopMinutes: 0 })
      const back = run({ 'idle-shutdown': 'default' })
      await handler(back.context)
      expect(back.sent[0]!.params).toMatchObject({ idleStopMinutes: null })
    } finally {
      log.mockRestore()
    }
  })

  it('refuses an unknown auto-close choice or idle value before calling the host', async () => {
    const choice = run({ 'auto-close': 'sometimes' })
    await expect(handler(choice.context)).rejects.toThrow(/on-item-done or off/)
    const idle = run({ 'idle-shutdown': 'soon' })
    await expect(handler(idle.context)).rejects.toThrow(/minutes/)
    expect(choice.sent).toEqual([])
    expect(idle.sent).toEqual([])
  })

  it('needs at least one of the two', async () => {
    const { context, sent } = run({})
    await expect(handler(context)).rejects.toThrow(/--auto-close/)
    expect(sent).toEqual([])
  })
})
