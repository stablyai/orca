import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  normalizeCommandPositionals,
  parseArgs,
  REPEATED_FLAG_SEPARATOR,
  validateCommandAndFlags
} from '../arguments/args'
import type { HandlerContext } from '../dispatch/dispatch'
import { COMMAND_SPECS } from '../specs'
import { BOT_HANDLERS } from './bot'

describe('bot chats close CLI', () => {
  beforeEach(() => {
    process.exitCode = 0
  })

  afterEach(() => {
    vi.restoreAllMocks()
    process.exitCode = 0
  })

  it('accepts variadic ids and prints every close result without hiding a refusal', async () => {
    const paths = COMMAND_SPECS.map((spec) => spec.path)
    const parsed = normalizeCommandPositionals(
      COMMAND_SPECS,
      parseArgs(
        ['bot', 'chats', 'close', 'chat:one', 'two', '--bot', 'ranger'],
        paths,
        COMMAND_SPECS
      )
    )
    expect(() => validateCommandAndFlags(COMMAND_SPECS, parsed)).not.toThrow()

    const sent: { method: string; params: unknown }[] = []
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only flags, json and client.call.
    const context = {
      flags: parsed.flags,
      json: false,
      client: {
        call: async (method: string, params: unknown) => {
          sent.push({ method, params })
          return {
            ok: true,
            result: {
              bot: 'ranger',
              results: [
                { chatId: 'one', status: 'closed' },
                { chatId: 'two', status: 'refused', reason: 'current' }
              ]
            }
          }
        }
      }
    } as unknown as HandlerContext

    await BOT_HANDLERS['bot chats close']!(context)

    expect(sent).toEqual([
      {
        method: 'bots.chats.close',
        params: expect.objectContaining({ bot: 'ranger', chatIds: ['chat:one', 'two'] })
      }
    ])
    expect(log).toHaveBeenCalledWith(
      'Closed chat:one; history retained.\nRefused chat:two: current.'
    )
    expect(process.exitCode).toBe(1)
  })

  it('passes repeated flag ids and reports idempotent closure', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only flags, json and client.call.
    const context = {
      flags: new Map([['chat', ['one', 'two'].join(REPEATED_FLAG_SEPARATOR)]]),
      json: false,
      client: {
        call: async () => ({
          ok: true,
          result: {
            bot: 'ranger',
            results: [
              { chatId: 'one', status: 'already-closed' },
              { chatId: 'two', status: 'already-closed' }
            ]
          }
        })
      }
    } as unknown as HandlerContext

    await BOT_HANDLERS['bot chats close']!(context)

    expect(log).toHaveBeenCalledWith(
      'Already closed chat:one; history retained.\nAlready closed chat:two; history retained.'
    )
    expect(process.exitCode).toBe(0)
  })
})
