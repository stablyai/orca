import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { getBotTargetFlags } from './automation-bot-create'

describe('getBotTargetFlags rejects --setup with --bot', () => {
  it('refuses --setup run before any RPC', async () => {
    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getBotTargetFlags only calls client.call.
    const client = { call } as unknown as RuntimeClient
    await expect(
      getBotTargetFlags(
        new Map<string, string | boolean>([
          ['bot', 'ops-bot'],
          ['setup', 'run']
        ]),
        client,
        undefined,
        { dtstart: 0 }
      )
    ).rejects.toThrow('--setup cannot be used with --bot')
    expect(call).not.toHaveBeenCalled()
  })

  it('refuses --setup skip the same way', async () => {
    const call = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: getBotTargetFlags only calls client.call.
    const client = { call } as unknown as RuntimeClient
    await expect(
      getBotTargetFlags(
        new Map<string, string | boolean>([
          ['bot', 'ops-bot'],
          ['setup', 'skip']
        ]),
        client,
        undefined,
        { dtstart: 0 }
      )
    ).rejects.toThrow('--setup cannot be used with --bot')
    expect(call).not.toHaveBeenCalled()
  })
})
