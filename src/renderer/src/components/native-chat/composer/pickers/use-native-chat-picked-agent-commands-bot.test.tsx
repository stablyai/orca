// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionCommandsResult } from '../../../../../../shared/agent-session/agent-session-wire'
import { BOTS_CHAT_SET_AGENT_RUNTIME_CAPABILITY } from '../../../../../../shared/bot-runtime-capabilities'
import { useNativeChatPickedAgentCommands } from './use-native-chat-picked-agent-commands'

const mocks = vi.hoisted(() => ({
  call: vi.fn<() => Promise<AgentSessionCommandsResult>>(),
  // An unreleased host: it takes bots.chat.setAgent but does not list picked-agent commands.
  supported: new Set<string>()
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: mocks.call
}))

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: (target: unknown, capability: string) =>
    target && mocks.supported.has(capability) ? 'supported' : 'unsupported'
}))

const remote = { kind: 'environment', environmentId: 'env-1' } as const
const pick = { agent: 'codex' } as const

beforeEach(() => {
  mocks.call.mockReset()
  mocks.call.mockResolvedValue({ commands: [] })
  mocks.supported = new Set([BOTS_CHAT_SET_AGENT_RUNTIME_CAPABILITY])
})

afterEach(() => cleanup())

describe('useNativeChatPickedAgentCommands on a remote host before the release', () => {
  it('reads the picked agent commands of a bot chat whose host takes bots.chat.setAgent', async () => {
    renderHook(() =>
      useNativeChatPickedAgentCommands(
        { target: remote, allowProviderSwitch: true },
        'session-1',
        pick,
        true
      )
    )
    await waitFor(() => expect(mocks.call).toHaveBeenCalledTimes(1))
    expect(mocks.call).toHaveBeenCalledWith(remote, 'agentSession.commands', {
      sessionId: 'session-1',
      pickedAgent: { agent: 'codex', permissionMode: undefined }
    })
  })

  it('reads nothing for an ordinary chat on that host', async () => {
    renderHook(() => useNativeChatPickedAgentCommands({ target: remote }, 'session-1', pick, true))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(mocks.call).not.toHaveBeenCalled()
  })
})
