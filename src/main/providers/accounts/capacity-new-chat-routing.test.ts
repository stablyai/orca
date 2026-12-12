import { expect, it } from 'vitest'
import { capacityNewChatAgent } from './capacity-new-chat-routing'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

it('routes only uncommitted, unpinned work on a capacity refusal, preserving committed provider identity on retry', async () => {
  const settings = {
    accountCapacityRouting: true,
    accountCapacityGemini: true,
    accountBudgets: { claude: { personal: { windows: {} } } }
  }
  const unavailable = new AgentSessionPreSpawnError(new Error('reserved'), {
    reason: 'accountCapacityUnavailable'
  })
  let geminiAvailable = true
  const input = {
    agent: 'claude' as const,
    allowed: true,
    settings: () => settings,
    existing: async () => undefined,
    geminiSupported: async () => true,
    check: async (provider: string) => {
      if (provider !== 'gemini' || !geminiAvailable) {
        throw unavailable
      }
    }
  }
  expect(await capacityNewChatAgent(input)).toBe('gemini')
  expect(await capacityNewChatAgent({ ...input, allowed: false })).toBe('claude')
  expect(await capacityNewChatAgent({ ...input, check: async () => undefined })).toBe('claude')
  geminiAvailable = false
  await expect(capacityNewChatAgent(input)).rejects.toBe(unavailable)
  expect(
    await capacityNewChatAgent({ ...input, existing: async () => ({ provider: 'gemini' }) })
  ).toBe('gemini')
  await expect(
    capacityNewChatAgent({
      ...input,
      check: async () => {
        throw new Error('authentication')
      }
    })
  ).rejects.toThrow('authentication')
})
