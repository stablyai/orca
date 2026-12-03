// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNativeChatHarnessSwitch } from './use-native-chat-harness-switch'

const { released } = vi.hoisted(() => ({ released: vi.fn(() => true) }))

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({
    isAgentSessionProviderSwitchReleased: released
  })
)

const args = {
  sessionId: 'session',
  target: { kind: 'local' as const },
  activeAgent: 'claude',
  pendingSwitch: null,
  fence: 1,
  transportEnabled: true
}

afterEach(() => {
  cleanup()
  released.mockReturnValue(true)
})

it('clears the target when switching back to the current agent before send', async () => {
  const hook = renderHook(() => useNativeChatHarnessSwitch(args))
  await act(async () => {
    await hook.result.current?.switchTo('codex', { model: 'gpt-6.2-sol' })
  })
  expect(hook.result.current?.targetSelection).toEqual({
    agent: 'codex',
    options: { model: 'gpt-6.2-sol' }
  })
  await act(async () => {
    await hook.result.current?.switchTo('claude')
  })
  expect(hook.result.current?.targetSelection).toBeUndefined()
})

it('keeps switching unavailable when the gate is off', async () => {
  released.mockReturnValue(false)
  const hook = renderHook(() => useNativeChatHarnessSwitch(args))
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex')).toBe(false)
  })
  expect(hook.result.current?.targetSelection).toBeUndefined()
})
