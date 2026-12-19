import { describe, expect, it, vi } from 'vitest'
import { CONVERSATION_HANDLERS } from './conversation'
import type { RuntimeClient } from '../runtime/client'

const URI = 'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=local'

function fakeClient() {
  const call = vi.fn(async () => ({
    id: 'req-1',
    ok: true,
    result: {
      reference: { uri: URI, title: 'Earlier work', agent: 'claude' },
      messages: [],
      nextCursor: null,
      warnings: []
    },
    _meta: { runtimeId: 'rt-1' }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the conversation handler only calls client.call.
  return { client: { call } as unknown as RuntimeClient, call }
}

describe('conversation CLI numeric flag validation', () => {
  it('rejects bare or empty --from and --limit flags instead of coercing booleans or blanks', async () => {
    const { client, call } = fakeClient()
    for (const [flag, value] of [
      ['from', true],
      ['limit', true],
      ['from', ''],
      ['limit', '   ']
    ] as const) {
      const flags = new Map<string, string | boolean>([
        ['reference', URI],
        [flag, value]
      ])
      await expect(
        CONVERSATION_HANDLERS['conversation read']!({ client, flags, cwd: '/', json: true })
      ).rejects.toThrow(`--${flag}`)
    }
    expect(call).not.toHaveBeenCalled()
  })

  it('preserves --from 0 and omitted defaults', async () => {
    const { client, call } = fakeClient()
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    try {
      await CONVERSATION_HANDLERS['conversation read']!({
        client,
        flags: new Map<string, string | boolean>([
          ['reference', URI],
          ['from', '0']
        ]),
        cwd: '/',
        json: true
      })
      expect(call).toHaveBeenLastCalledWith('conversation.read', {
        reference: URI,
        fromMessage: 0
      })

      await CONVERSATION_HANDLERS['conversation read']!({
        client,
        flags: new Map<string, string | boolean>([['reference', URI]]),
        cwd: '/',
        json: true
      })
      expect(call).toHaveBeenLastCalledWith('conversation.read', { reference: URI })
    } finally {
      stdout.mockRestore()
    }
  })
})
