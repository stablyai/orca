import { describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_HANDLERS } from './bot'

describe('orca bot chats read --limit', () => {
  it('rejects an empty --limit before reading the room', async () => {
    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only flags before it fails.
    const context = {
      flags: new Map<string, string | boolean>([
        ['chat', 'bot-group-member-ranger'],
        ['limit', '']
      ]),
      client: { call },
      json: true,
      cwd: process.cwd()
    } as unknown as HandlerContext

    await expect(BOT_HANDLERS['bot chats read']!(context)).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Missing value for --limit.'
    })
    expect(call).not.toHaveBeenCalled()
  })
})
