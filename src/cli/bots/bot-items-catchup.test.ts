import { describe, expect, it } from 'vitest'
import { BOTS_ITEM_CATCH_UP_RUNTIME_CAPABILITY } from '../../shared/bots/bot-item-catchup-capability'
import { RuntimeClientError } from '../runtime/connection/types'
import { BOT_ITEM_HANDLERS, parseCatchUpSince } from './bot-items'

describe('parseCatchUpSince', () => {
  it('accepts any number of fractional-second digits and compact timezone offsets', () => {
    const expected = Date.parse('2026-12-01T09:00:00.123Z')
    expect(parseCatchUpSince('2026-12-01T09:00:00.1234567Z')).toBe(expected)
    expect(parseCatchUpSince('2026-12-01T09:00:00.123456Z')).toBe(expected)
    expect(parseCatchUpSince('2026-12-01T01:00:00.1234567-0800')).toBe(expected)
    expect(parseCatchUpSince('2026-12-01T09:00:00.5Z')).toBe(Date.parse('2026-12-01T09:00:00.500Z'))
  })

  it('rejects empty strings and invalid calendar dates', () => {
    expect(() => parseCatchUpSince('')).toThrow(RuntimeClientError)
    expect(() => parseCatchUpSince('2026-02-30T09:00:00Z')).toThrow(RuntimeClientError)
  })
})

describe('bot item list --catch-up capability check', () => {
  it('refuses older hosts missing the catch-up capability with an update message', async () => {
    const calls: string[] = []
    const client = {
      call: async (
        method: string,
        _params: unknown,
        options?: { requestSelection?: { paramsForStatus: (raw: unknown) => unknown } }
      ) => {
        calls.push(method)
        options?.requestSelection?.paramsForStatus({ capabilities: [] })
        return { ok: true, result: { botId: 'b1', botName: 'Helper', items: [], counts: {} } }
      }
    }

    await expect(
      BOT_ITEM_HANDLERS['bot item list']!({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test client stub exercising requestSelection.paramsForStatus.
        client: client as never,
        flags: new Map([['catch-up', 'true']]),
        json: false,
        cwd: '/tmp'
      })
    ).rejects.toThrow(/Update Orca on that host/)
    expect(calls).toEqual(['bots.items.list'])

    const supportedClient = {
      call: async (
        _method: string,
        _params: unknown,
        options?: { requestSelection?: { paramsForStatus: (raw: unknown) => unknown } }
      ) => {
        options?.requestSelection?.paramsForStatus({
          capabilities: [BOTS_ITEM_CATCH_UP_RUNTIME_CAPABILITY]
        })
        return {
          ok: true,
          result: {
            botId: 'b1',
            botName: 'Helper',
            items: [],
            counts: {},
            catchUp: { cutoffAt: 1_000 }
          }
        }
      }
    }
    await expect(
      BOT_ITEM_HANDLERS['bot item list']!({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal test client stub exercising capability acceptance.
        client: supportedClient as never,
        flags: new Map([['catch-up', 'true']]),
        json: true,
        cwd: '/tmp'
      })
    ).resolves.toBeUndefined()
  })
})
