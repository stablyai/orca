// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionCommandsResult } from '../../../../../../shared/agent-session/agent-session-wire'
import { useStructuredAgentSessionCommandMenu } from './structured-agent-session-command-refresh'
import { useNativeChatPickedAgentCommands } from './use-native-chat-picked-agent-commands'

const mocks = vi.hoisted(() => ({
  call: vi.fn<() => Promise<AgentSessionCommandsResult>>(),
  commandsChanged: new Set<() => void>()
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: mocks.call
}))

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: () => 'supported'
}))

vi.mock('../../session/structured/read/structured-agent-session-read-owner', () => ({
  getStructuredAgentSessionReadOwner: () => ({
    subscribeCommandsChanged: (listener: () => void) => {
      mocks.commandsChanged.add(listener)
      return () => mocks.commandsChanged.delete(listener)
    }
  })
}))

const target = { kind: 'local' } as const
const pending: AgentSessionCommandsResult = { commandsPending: true }
function openMenu() {
  const hook = renderHook(() =>
    useStructuredAgentSessionCommandMenu(target, 'session-1', true, 'codex')
  )
  act(() => hook.result.current.setCommandsMenuOpen(true))
  return hook
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  mocks.call.mockReset()
  mocks.commandsChanged.clear()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('useStructuredAgentSessionCommandMenu', () => {
  it('does not re-render when a quick read settles', async () => {
    mocks.call.mockResolvedValue({ commands: [] })
    let renders = 0
    const hook = renderHook(() => {
      renders += 1
      return useStructuredAgentSessionCommandMenu(target, 'session-1', true, 'codex')
    })
    act(() => hook.result.current.setCommandsMenuOpen(true))
    const opened = renders
    await advance(1_000)
    expect(mocks.call).toHaveBeenCalledTimes(1)
    expect(renders).toBe(opened)
  })

  it('keeps checking while discovery is pending until a settled read or the query giving up clears it', async () => {
    mocks.call.mockResolvedValue(pending)
    const hook = openMenu()
    await advance(30_000)
    expect(hook.result.current.commandsChecking).toBe(true)

    mocks.call.mockResolvedValue({ commands: [] })
    await advance(10_000)
    expect(hook.result.current.commandsChecking).toBe(false)

    mocks.call.mockResolvedValue(pending)
    act(() => hook.result.current.refreshCommands())
    await advance(0)
    expect(hook.result.current.commandsChecking).toBe(true)
    await advance(330_000)
    expect(hook.result.current.commandsChecking).toBe(false)
  })

  it('stops checking when reads fail after a pending answer', async () => {
    mocks.call
      .mockResolvedValueOnce(pending)
      .mockRejectedValue(new Error('Command discovery unavailable'))
    const hook = openMenu()
    await advance(10_000)
    expect(hook.result.current.commandsChecking).toBe(true)
    await advance(30_000)
    expect(hook.result.current.commandsChecking).toBe(false)
  })
})

describe('useNativeChatPickedAgentCommands', () => {
  it('stops a pending pick checking when the query reaches its deadline', async () => {
    mocks.call.mockResolvedValue(pending)
    const pick = { agent: 'codex' } as const
    const hook = renderHook(() =>
      useNativeChatPickedAgentCommands({ target }, 'session-1', pick, false)
    )
    act(() => hook.result.current.setOpen(true))
    await advance(30_000)
    expect(hook.result.current.checking).toBe(true)
    await advance(330_000)
    expect(hook.result.current.checking).toBe(false)
  })
})
