import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  call,
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  envelope,
  STRUCTURED_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'
import { STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS } from './structured-agent-session-prompt-response'

const release = vi.hoisted(() => ({ on: false }))
vi.mock(
  '../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => release.on })
)

const switchProvider = vi.fn(async () => ({
  ok: true,
  replayed: false,
  value: { agent: 'claude', applied: 'immediate', options: {} }
}))

beforeEach(() => {
  release.on = false
  switchProvider.mockClear()
  const host = Object.assign(hostStub(), {
    sessionAgent: vi.fn(() => 'codex'),
    mutations: { switchProvider }
  })
  Reflect.set(host, 'deps', { ...host.deps, store: { getRecord: () => null } })
  setStructuredAgentSessionHost(host)
})
afterEach(clearStructuredHostStub)

function requestSwitch() {
  return call(
    'agentSession.switchProvider',
    { envelope: envelope(), agent: 'claude' },
    STRUCTURED_CLIENT,
    { resolveStructuredAgentAccountHome: vi.fn() },
    STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS
  )
}

it('refuses an in-chat agent switch and stops advertising it until released', async () => {
  const reply = await requestSwitch()
  expect(reply).toMatchObject({
    ok: true,
    result: {
      ok: false,
      refusal: {
        code: 'structured_agent_session_unsupported',
        details: { reason: 'hostUnsupported' }
      }
    }
  })
  expect(switchProvider).not.toHaveBeenCalled()
  vi.resetModules()
  const hidden =
    await import('../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities')
  expect(hidden.AGENT_SESSION_RUNTIME_CAPABILITIES).not.toContain(
    'agent-session.switch-provider.v1'
  )

  release.on = true
  expect(await requestSwitch()).toMatchObject({ ok: true, result: { ok: true } })
  expect(switchProvider).toHaveBeenCalledTimes(1)
  vi.resetModules()
  const shown =
    await import('../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities')
  expect(shown.AGENT_SESSION_RUNTIME_CAPABILITIES).toContain('agent-session.switch-provider.v1')
})
