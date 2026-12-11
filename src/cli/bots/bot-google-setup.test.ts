import { describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_GOOGLE_SETUP_HANDLERS } from './bot-google-setup'

describe('orca bot google-setup set --account', () => {
  it('refuses an empty --account instead of dropping it and saving the other fields', () => {
    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only flags before it fails.
    const context = {
      flags: new Map<string, string | boolean>([
        ['account', ''],
        ['kind', 'personal']
      ]),
      client: { call },
      json: true,
      cwd: process.cwd()
    } as unknown as HandlerContext

    expect(() => BOT_GOOGLE_SETUP_HANDLERS['bot google-setup set']!(context)).toThrow(
      'Missing value for --account'
    )
    expect(call).not.toHaveBeenCalled()
  })
})
