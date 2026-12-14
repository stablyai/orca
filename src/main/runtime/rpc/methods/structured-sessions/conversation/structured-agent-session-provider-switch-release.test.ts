import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS } from './structured-agent-session-prompt-response'

const release = vi.hoisted(() => ({ on: false }))
vi.mock(
  '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => release.on })
)

beforeEach(() => {
  release.on = false
})
afterEach(() => {
  vi.resetModules()
})

it('hides the in-chat agent switch capability until released and removes the legacy switchProvider RPC', async () => {
  expect(
    STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS.map((method) => String(method.name))
  ).not.toContain('agentSession.switchProvider')
  vi.resetModules()
  const hidden =
    await import('../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities')
  expect(hidden.AGENT_SESSION_RUNTIME_CAPABILITIES).not.toContain(
    'agent-session.switch-provider.v2'
  )

  release.on = true
  vi.resetModules()
  const shown =
    await import('../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities')
  expect(shown.AGENT_SESSION_RUNTIME_CAPABILITIES).toContain('agent-session.switch-provider.v2')
  // v1 meant the removed switchProvider RPC; an old client seeing it would call that RPC.
  expect(shown.AGENT_SESSION_RUNTIME_CAPABILITIES).not.toContain('agent-session.switch-provider.v1')
})
