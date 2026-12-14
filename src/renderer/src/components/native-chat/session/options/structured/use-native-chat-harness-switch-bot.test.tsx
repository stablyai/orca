// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNativeChatHarnessSwitch } from './use-native-chat-harness-switch'
import { clearDraftMemoryForTests } from '../../../drafts/native-chat-composer-draft-memory'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../../drafts/native-chat-composer-draft-storage'
import { resetNativeChatComposerDraftPersistenceForTests } from '../../../drafts/native-chat-composer-draft-persistence'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from '../../../drafts/native-chat-composer-draft-load'

const { callSession, callBot } = vi.hoisted(() => ({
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
  useStructuredAgentSessionHostCapabilityState: () => 'unknown'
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
})

it('switches an idle bot chat at once through bots.chat.setAgent without staging a pick', async () => {
  const hook = renderHook(() => useNativeChatHarnessSwitch({ ...botArgs, turnRunning: false }))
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
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex')).toBe(false)
  })
  expect(callBot).not.toHaveBeenCalled()
  expect(callSession).not.toHaveBeenCalled()
})
