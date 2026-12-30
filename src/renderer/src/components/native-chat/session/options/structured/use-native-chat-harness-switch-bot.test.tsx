// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNativeChatHarnessSwitch } from './use-native-chat-harness-switch'
import { AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { BOTS_CHAT_SET_AGENT_RUNTIME_CAPABILITY } from '../../../../../../../shared/bot-runtime-capabilities'
import { clearDraftMemoryForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { resetNativeChatComposerDraftPersistenceForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-load'

const { callSession, callBot, hostCapabilities } = vi.hoisted(() => ({
  hostCapabilities: new Map<string, string>(),
  callSession: vi.fn<
    (target: unknown, method: string, params?: unknown) => Promise<{ ok: boolean }>
  >(() => Promise.resolve({ ok: true })),
  callBot: vi.fn<(bot: unknown, method: string, params?: unknown) => Promise<unknown>>(() =>
    Promise.resolve({})
  )
}))

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => false })
)
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: (target: unknown, capability: string) =>
    target ? (hostCapabilities.get(capability) ?? 'unknown') : 'unknown'
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: callSession
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusViewSelector: () => null
}))
vi.mock('@/lib/bot-hosts', () => ({ callBotRpc: callBot }))

const BOT = { id: 'bot-1', hostId: 'local' }
const CODEX = { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
const botArgs = {
  sessionId: 'bot-session',
  target: { kind: 'local' as const },
  activeAgent: 'claude',
  fence: 1,
  transportEnabled: true,
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test host id literal.
  bot: BOT as never,
  allowProviderSwitch: true
}

beforeEach(async () => {
  setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
  resetNativeChatComposerDraftLoadForTests()
  await hydrateNativeChatComposerDrafts()
})

afterEach(() => {
  cleanup()
  callSession.mockReset()
  callSession.mockResolvedValue({ ok: true })
  callBot.mockReset()
  callBot.mockResolvedValue({})
  clearDraftMemoryForTests()
  resetNativeChatComposerDraftPersistenceForTests()
  setNativeChatComposerDraftStorageForTests(null)
  hostCapabilities.clear()
})

it('switches an idle bot chat at once through bots.chat.setAgent without staging a pick', async () => {
  const hook = renderHook(() => useNativeChatHarnessSwitch({ ...botArgs, turnRunning: false }))
  // The command picker and the option pickers read this to offer the switch before the release.
  expect(hook.result.current?.allowProviderSwitch).toBe(true)
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex', CODEX.options)).toBe(true)
  })
  expect(callBot).toHaveBeenCalledWith(
    BOT,
    'bots.chat.setAgent',
    expect.objectContaining({ botId: 'bot-1', chatId: 'bot-session', agent: 'codex' })
  )
  expect(callSession).not.toHaveBeenCalled()
  expect(hook.result.current?.pickedTargetSelection).toBeUndefined()
})

it('stages a bot chat pick on the host while a turn runs, though switching is unreleased', async () => {
  const hook = renderHook(() => useNativeChatHarnessSwitch({ ...botArgs, turnRunning: true }))
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex', CODEX.options)).toBe(true)
  })
  expect(callBot).not.toHaveBeenCalled()
  expect(callSession).toHaveBeenCalledWith(
    botArgs.target,
    'agentSession.setTargetSelection',
    expect.objectContaining({ targetSelection: CODEX })
  )
  expect(hook.result.current?.selectedAgent).toBe('codex')
  expect(hook.result.current?.targetSelection).toEqual(CODEX)
})

it('falls back to a staged pick when the idle bot chat refuses the immediate switch', async () => {
  callBot.mockRejectedValueOnce(new Error('busy'))
  const hook = renderHook(() => useNativeChatHarnessSwitch({ ...botArgs, turnRunning: false }))
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex', CODEX.options)).toBe(true)
  })
  expect(callSession).toHaveBeenCalledWith(
    botArgs.target,
    'agentSession.setTargetSelection',
    expect.objectContaining({ targetSelection: CODEX })
  )
  expect(hook.result.current?.switching).toBe(false)
  expect(hook.result.current?.targetSelection).toEqual(CODEX)
})

it('keeps an ordinary chat unable to switch while unreleased', async () => {
  const hook = renderHook(() =>
    useNativeChatHarnessSwitch({ ...botArgs, bot: null, allowProviderSwitch: false })
  )
  expect(hook.result.current?.allowProviderSwitch).toBeUndefined()
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex')).toBe(false)
  })
  expect(callBot).not.toHaveBeenCalled()
  expect(callSession).not.toHaveBeenCalled()
})

const remoteBotArgs = {
  ...botArgs,
  target: { kind: 'environment' as const, environmentId: 'env-1' },
  turnRunning: false
}

it('switches an idle bot chat on a paired host that takes bots.chat.setAgent', async () => {
  hostCapabilities.set(AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY, 'unsupported')
  hostCapabilities.set(BOTS_CHAT_SET_AGENT_RUNTIME_CAPABILITY, 'supported')
  const hook = renderHook(() => useNativeChatHarnessSwitch(remoteBotArgs))
  expect(hook.result.current).not.toBeNull()
  expect(hook.result.current?.unavailable).toBeUndefined()
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex', CODEX.options)).toBe(true)
  })
  expect(callBot).toHaveBeenCalledWith(BOT, 'bots.chat.setAgent', expect.anything())
})

it('names an older paired host that cannot switch a bot chat', async () => {
  hostCapabilities.set(BOTS_CHAT_SET_AGENT_RUNTIME_CAPABILITY, 'unsupported')
  const hook = renderHook(() => useNativeChatHarnessSwitch(remoteBotArgs))
  expect(hook.result.current?.unavailable).toEqual({
    environmentId: 'env-1',
    reason: 'host-unsupported'
  })
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex')).toBe(false)
  })
  expect(callBot).not.toHaveBeenCalled()
})

it('keeps a switch applying in one chat out of the chat shown next', async () => {
  let reject: (error: Error) => void = () => {}
  callBot.mockReturnValueOnce(
    new Promise((_resolve, fail) => {
      reject = fail
    })
  )
  const hook = renderHook(
    (props: { sessionId: string }) =>
      useNativeChatHarnessSwitch({ ...botArgs, ...props, turnRunning: false }),
    { initialProps: { sessionId: 'chat-a' } }
  )
  let first: Promise<boolean | undefined> = Promise.resolve(undefined)
  act(() => {
    first = hook.result.current!.switchTo('codex', CODEX.options)
  })
  expect(hook.result.current?.switching).toBe(true)
  hook.rerender({ sessionId: 'chat-b' })
  expect(hook.result.current?.selectedAgent).toBe('claude')
  expect(hook.result.current?.switching).toBe(false)
  await act(async () => {
    reject(new Error('busy'))
    expect(await first).toBe(false)
  })
  // Chat A's refused switch must not stage its pick once chat B is shown.
  expect(callSession).not.toHaveBeenCalled()
})

function pendingBotCall(): { settle: (error?: Error) => void } {
  let resolve: () => void = () => {}
  let reject: (error: Error) => void = () => {}
  callBot.mockReturnValueOnce(
    new Promise<void>((done, fail) => {
      resolve = done
      reject = fail
    })
  )
  return { settle: (error) => (error ? reject(error) : resolve()) }
}

it('refuses a second pick while the bot chat switch is still applying', async () => {
  const applying = pendingBotCall()
  const hook = renderHook(() => useNativeChatHarnessSwitch({ ...botArgs, turnRunning: false }))
  let first: Promise<boolean | undefined> = Promise.resolve(undefined)
  act(() => {
    first = hook.result.current!.switchTo('codex', CODEX.options)
  })
  await act(async () => {
    expect(await hook.result.current?.switchTo('claude', { model: 'opus' })).toBe(false)
  })
  expect(callBot).toHaveBeenCalledTimes(1)
  expect(callSession).not.toHaveBeenCalled()
  await act(async () => {
    applying.settle()
    expect(await first).toBe(true)
  })
})

it('keeps the next chat switching when an earlier chat switch settles', async () => {
  const chatA = pendingBotCall()
  const chatB = pendingBotCall()
  const hook = renderHook(
    (props: { sessionId: string }) =>
      useNativeChatHarnessSwitch({ ...botArgs, ...props, turnRunning: false }),
    { initialProps: { sessionId: 'chat-a' } }
  )
  act(() => {
    void hook.result.current!.switchTo('codex', CODEX.options)
  })
  hook.rerender({ sessionId: 'chat-b' })
  act(() => {
    void hook.result.current!.switchTo('codex', CODEX.options)
  })
  expect(hook.result.current?.switching).toBe(true)
  await act(async () => {
    chatA.settle(new Error('busy'))
  })
  expect(hook.result.current?.switching).toBe(true)
  await act(async () => {
    chatB.settle()
  })
  expect(hook.result.current?.switching).toBe(false)
})

it('stages a pick on a paired host that only takes bots.chat.setAgent while a turn runs', async () => {
  hostCapabilities.set(BOTS_CHAT_SET_AGENT_RUNTIME_CAPABILITY, 'supported')
  const hook = renderHook(() => useNativeChatHarnessSwitch({ ...remoteBotArgs, turnRunning: true }))
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex', CODEX.options)).toBe(true)
  })
  expect(callBot).not.toHaveBeenCalled()
  expect(callSession).toHaveBeenCalledWith(
    remoteBotArgs.target,
    'agentSession.setTargetSelection',
    expect.objectContaining({ targetSelection: CODEX })
  )
})
