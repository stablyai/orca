import { describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { dispatch } from '../dispatch/dispatch'
import { HANDLER_GROUPS } from '../dispatch/handler-group-manifest'
import { BOT_ITEM_HANDLERS } from './bot-items'

const botItemsGroup = HANDLER_GROUPS.find((group) => group.name === 'bot-items')

function reassignContext(sent: { method: string; params: unknown }[]): HandlerContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI handler reads only json, flags and client.call.
  return {
    cwd: process.cwd(),
    json: true,
    flags: new Map<string, string | boolean>([
      ['id', '1'],
      ['to', 'bot:Laisa'],
      ['expected-version', '5'],
      ['note', 'Reassignment test']
    ]),
    client: {
      call: async (method: string, params: unknown) => {
        sent.push({ method, params })
        return { ok: true, result: { item: { number: 1 }, eventId: null } }
      }
    }
  } as unknown as HandlerContext
}

describe('bot-items handler group routes', () => {
  it('registers every handler the module exports', () => {
    expect(botItemsGroup).toBeDefined()
    const keys = new Set(botItemsGroup!.keys)
    for (const handlerKey of Object.keys(BOT_ITEM_HANDLERS)) {
      expect(keys, `"${handlerKey}" is exported but not routed`).toContain(handlerKey)
    }
  })

  it('dispatches "bot item reassign" to the reassignment RPC instead of rejecting it', async () => {
    const sent: { method: string; params: unknown }[] = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      await dispatch(['bot', 'item', 'reassign'], reassignContext(sent))

      expect(sent).toHaveLength(1)
      expect(sent[0]).toMatchObject({
        method: 'bots.items.reassign',
        params: {
          item: '1',
          to: 'bot:Laisa',
          expectedVersion: 5,
          note: 'Reassignment test'
        }
      })
    } finally {
      logSpy.mockRestore()
    }
  })
})
