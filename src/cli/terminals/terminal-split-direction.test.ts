import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { TERMINAL_HANDLERS } from './terminal'

describe('terminal split --direction', () => {
  it('refuses a blank --direction instead of silently splitting horizontally', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler must fail before any client.call.
    const client = { call: vi.fn() } as unknown as RuntimeClient
    await expect(
      TERMINAL_HANDLERS['terminal split']({
        client,
        cwd: process.cwd(),
        flags: new Map<string, string | boolean>([
          ['terminal', 'term_1'],
          ['direction', '']
        ]),
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument', message: 'Missing value for --direction' })
    expect(client.call).not.toHaveBeenCalled()
  })

  it('keeps accepting an explicit horizontal direction', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the refusal path is exercised here.
    const client = {
      call: vi.fn().mockResolvedValue({
        id: 'c',
        ok: true,
        result: { split: { handle: 't2' } },
        _meta: { runtimeId: 'h' }
      })
    } as unknown as RuntimeClient
    vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await expect(
        TERMINAL_HANDLERS['terminal split']({
          client,
          cwd: process.cwd(),
          flags: new Map<string, string | boolean>([
            ['terminal', 'term_1'],
            ['direction', 'horizontal']
          ]),
          json: true
        })
      ).resolves.toBeUndefined()
    } finally {
      vi.restoreAllMocks()
    }
  })
})
