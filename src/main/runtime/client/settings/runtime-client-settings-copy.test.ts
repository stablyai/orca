import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { structuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { RuntimeClientSettingsController } from './runtime-client-settings'

vi.mock('../../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    deps: {
      store: {
        getConversation: (id: string) => (id.endsWith('.work') ? { agentCopy: id } : undefined)
      }
    }
  })
}))

it('protects saved defaults when a client has not yet seen the copy status', () => {
  const settings = getDefaultSettings('/home/test')
  const controller = new RuntimeClientSettingsController({
    getSettings: () => settings,
    runDurableMutation: () => {
      throw new Error('Chat picks use the settings store')
    },
    updateSettings: (patch) => Object.assign(settings, patch)
  })
  for (const agent of ['claude', 'codex'] as const) {
    const pick = (sessionId: string, modelId: string) =>
      controller.updateNativeChatSessionOptions({
        type: 'apply-picks',
        sessionId,
        agent,
        picks: [{ optionId: 'model', modelId, value: modelId }]
      })
    pick('ordinary', 'first')
    pick(`${agent}.work`, 'other')
    expect(structuredLaunchSeedOptions(settings, agent, 'chat')?.model).toBe('first')
    pick(agent === 'codex' ? 'claude.work' : 'codex.work', 'switched')
    expect(structuredLaunchSeedOptions(settings, agent, 'chat')?.model).toBe('switched')
  }
})
