// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNativeChatHarnessSwitch } from './use-native-chat-harness-switch'
import {
  refuse,
  type AgentSessionWireRefusal
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { clearDraftMemoryForTests } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  nativeChatComposerDraftWritesSettled,
  resetNativeChatComposerDraftPersistenceForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-load'

type SwitchReply = { ok: true } | { ok: false; refusal: AgentSessionWireRefusal }

const { released, remoteCapability, callSession, hostStatusSelector, clientVersion, toastError } =
  vi.hoisted(() => ({
    released: vi.fn(() => true),
    toastError: vi.fn(),
    remoteCapability: vi.fn<
      (target: unknown, capability: string) => 'supported' | 'unsupported' | 'unknown'
    >(() => 'unknown'),
    callSession: vi.fn<(target: unknown, method: string, params?: unknown) => Promise<SwitchReply>>(
      () => Promise.resolve({ ok: true })
    ),
    hostStatusSelector: vi.fn(() => null),
    clientVersion: vi.fn<() => Promise<string>>(() => Promise.resolve('1.4.295'))
  }))

vi.mock('sonner', () => ({ toast: { error: toastError } }))

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({
    isAgentSessionProviderSwitchReleased: released
  })
)

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: remoteCapability,
  structuredAgentSessionHostKey: (target: { kind: string; environmentId?: string }) =>
    target.kind === 'local' ? 'local' : `environment:${target.environmentId}`
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: callSession
}))

vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusViewSelector: hostStatusSelector
}))

const args = {
  sessionId: 'session',
  target: { kind: 'local' as const },
  activeAgent: 'claude',
  fence: 1,
  transportEnabled: true
}
const scope = structuredAgentSessionDraftScopeKey(args.sessionId)
const CODEX = { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
let disk: ReturnType<typeof createMemoryNativeChatComposerDraftStorage>

beforeEach(async () => {
  disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
  resetNativeChatComposerDraftLoadForTests()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { updater: { getVersion: clientVersion } }
  })
  await hydrateNativeChatComposerDrafts()
})

afterEach(() => {
  cleanup()
  released.mockReturnValue(true)
  remoteCapability.mockReset()
  remoteCapability.mockReturnValue('unknown')
  callSession.mockReset()
  callSession.mockResolvedValue({ ok: true })
  hostStatusSelector.mockClear()
  toastError.mockClear()
  clientVersion.mockReset()
  clientVersion.mockResolvedValue('1.4.295')
  clearDraftMemoryForTests()
  resetNativeChatComposerDraftPersistenceForTests()
  setNativeChatComposerDraftStorageForTests(null)
})

it('refuses a pick before saved drafts load, so the saved text survives', async () => {
  updateNativeChatComposerDraft(scope, { text: 'Review the migration' }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  const saved = new Map(disk.drafts)
  vi.resetModules()
  const storage = await import('@/store/native-chat/drafts/native-chat-composer-draft-storage')
  const restarted = storage.createMemoryNativeChatComposerDraftStorage()
  for (const [key, value] of saved) {
    restarted.drafts.set(key, value)
  }
  storage.setNativeChatComposerDraftStorageForTests(restarted)
  const testing = await import('@testing-library/react')
  const fresh = await import('./use-native-chat-harness-switch')
  const hook = testing.renderHook(() => fresh.useNativeChatHarnessSwitch(args))
  let accepted: boolean | undefined
  await testing.act(async () => {
    accepted = await hook.result.current?.switchTo('codex', CODEX.options)
  })
  expect(accepted).toBe(false)
  expect(toastError).toHaveBeenCalledOnce()
  expect(toastError).toHaveBeenCalledWith(expect.stringContaining("wasn't changed"))
  const load = await import('@/store/native-chat/drafts/native-chat-composer-draft-load')
  await load.hydrateNativeChatComposerDrafts()
  const store = await import('@/store/native-chat/drafts/native-chat-composer-draft-store')
  expect(store.readNativeChatComposerDraft(scope).text).toBe('Review the migration')
  hook.unmount()
})

it('reports an ordinary host refusal and restores the previously selected model', async () => {
  const refusal = refuse(
    'agent_session_operation_invalid',
    { reason: 'pickUnavailable', agent: 'claude', targetAgent: 'codex' },
    'The requested agent is unavailable.'
  )
  callSession.mockResolvedValueOnce({ ok: false, refusal })
  const hook = renderHook(() =>
    useNativeChatHarnessSwitch({ ...args, stagedTargetSelection: null })
  )

  await act(async () => {
    expect(await hook.result.current?.switchTo('codex', CODEX.options)).toBe(false)
  })

  expect(hook.result.current?.selectedAgent).toBe('claude')
  expect(readNativeChatComposerDraft(scope).targetSelection).toBeUndefined()
  expect(toastError).toHaveBeenCalledOnce()
  expect(toastError).toHaveBeenCalledWith(expect.stringContaining("isn't available"))
  expect(hook.result.current?.switchFailure).toContain("isn't available")
  await act(async () => {
    expect(await hook.result.current?.switchTo('antigravity')).toBe(true)
  })
  expect(hook.result.current?.switchFailure).toBeUndefined()
})

it('reports an unconfirmed transport failure without claiming the setting was refused', async () => {
  callSession.mockRejectedValueOnce(new Error('connection interrupted after dispatch'))
  const hook = renderHook(() =>
    useNativeChatHarnessSwitch({ ...args, stagedTargetSelection: null })
  )

  await act(async () => {
    expect(await hook.result.current?.switchTo('antigravity')).toBe(false)
  })

  expect(hook.result.current?.selectedAgent).toBe('claude')
  expect(toastError).toHaveBeenCalledOnce()
  expect(toastError).toHaveBeenCalledWith(expect.stringContaining("couldn't confirm"))
})

it('ignores out-of-order earlier switchTo RPC failure so it does not clobber a newer pick', async () => {
  let resolveFirst: (value: SwitchReply) => void = () => {}
  callSession
    .mockImplementationOnce(
      () =>
        new Promise<SwitchReply>((resolve) => {
          resolveFirst = resolve
        })
    )
    .mockResolvedValueOnce({ ok: true })

  const hook = renderHook(() =>
    useNativeChatHarnessSwitch({ ...args, stagedTargetSelection: null })
  )
  let firstPromise: Promise<boolean> | undefined
  act(() => {
    firstPromise = hook.result.current?.switchTo('codex', CODEX.options, 'GPT-6.2 Sol')
  })
  await act(async () => {
    expect(await hook.result.current?.switchTo('antigravity')).toBe(true)
  })
  expect(hook.result.current?.selectedAgent).toBe('antigravity')

  // Earlier codex RPC now fails; antigravity must survive in both state and localStorage.
  await act(async () => {
    resolveFirst({
      ok: false,
      refusal: refuse(
        'agent_session_operation_invalid',
        { reason: 'pickUnavailable' },
        'Unavailable'
      )
    })
    expect(await firstPromise).toBe(false)
  })
  expect(hook.result.current?.selectedAgent).toBe('antigravity')
  expect(readNativeChatComposerDraft(scope).targetSelection?.agent).toBe('antigravity')
  expect(toastError).not.toHaveBeenCalled()
  expect(hook.result.current?.switchFailure).toBeUndefined()
})

it('does not present a refusal from before the active provider changed', async () => {
  let settle: (value: SwitchReply) => void = () => {}
  callSession.mockImplementationOnce(
    () =>
      new Promise<SwitchReply>((resolve) => {
        settle = resolve
      })
  )
  const hook = renderHook(
    ({ activeAgent }) =>
      useNativeChatHarnessSwitch({ ...args, activeAgent, stagedTargetSelection: null }),
    { initialProps: { activeAgent: 'claude' } }
  )
  let pending: Promise<boolean> | undefined
  act(() => {
    pending = hook.result.current?.switchTo('codex', CODEX.options)
  })
  hook.rerender({ activeAgent: 'antigravity' })
  await act(async () => {
    settle({
      ok: false,
      refusal: refuse(
        'agent_session_operation_invalid',
        { reason: 'pickUnavailable' },
        'Unavailable'
      )
    })
    expect(await pending).toBe(false)
  })
  expect(hook.result.current?.selectedAgent).toBe('antigravity')
  expect(hook.result.current?.switchFailure).toBeUndefined()
  expect(toastError).not.toHaveBeenCalled()
})

it('retires a pending pick when the same session is shown on another host', async () => {
  let settle: (value: SwitchReply) => void = () => {}
  remoteCapability.mockReturnValue('supported')
  callSession.mockImplementationOnce(
    () =>
      new Promise<SwitchReply>((resolve) => {
        settle = resolve
      })
  )
  const initialProps: {
    target: { kind: 'environment'; environmentId: string }
    stagedTargetSelection: { agent: string } | null
  } = { target: { kind: 'environment', environmentId: 'old' }, stagedTargetSelection: null }
  const hook = renderHook(
    ({ target, stagedTargetSelection }) =>
      useNativeChatHarnessSwitch({ ...args, target, stagedTargetSelection }),
    { initialProps }
  )
  let pending: Promise<boolean> | undefined
  act(() => {
    pending = hook.result.current?.switchTo('codex', CODEX.options)
  })
  expect(hook.result.current?.targetSelection).toEqual(CODEX)
  hook.rerender({
    target: { kind: 'environment', environmentId: 'new' },
    stagedTargetSelection: { agent: 'antigravity' }
  })
  expect(hook.result.current?.targetSelection).toEqual({ agent: 'antigravity' })
  expect(readNativeChatComposerDraft(scope).targetSelection).toBeUndefined()
  await act(async () => {
    settle({
      ok: false,
      refusal: refuse(
        'agent_session_operation_invalid',
        { reason: 'pickUnavailable' },
        'Unavailable'
      )
    })
    expect(await pending).toBe(false)
  })
  expect(hook.result.current?.targetSelection).toEqual({ agent: 'antigravity' })
  expect(hook.result.current?.switchFailure).toBeUndefined()
})

it('does not let an earlier in-flight request publishing Codex override a newer in-flight cancel to Claude', async () => {
  let resolveA: (value: SwitchReply) => void = () => {}
  let resolveB: (value: SwitchReply) => void = () => {}
  callSession
    .mockImplementationOnce(
      () =>
        new Promise<SwitchReply>((resolve) => {
          resolveA = resolve
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise<SwitchReply>((resolve) => {
          resolveB = resolve
        })
    )
  let stagedTargetSelection: typeof CODEX | null = null
  const hook = renderHook(() => useNativeChatHarnessSwitch({ ...args, stagedTargetSelection }))

  let promiseA: Promise<boolean> | undefined
  let promiseB: Promise<boolean> | undefined
  act(() => {
    promiseA = hook.result.current?.switchTo('codex', CODEX.options, 'GPT-6.2 Sol')
  })
  act(() => {
    promiseB = hook.result.current?.switchTo('claude')
  })
  expect(hook.result.current?.selectedAgent).toBe('claude')

  // Request A commits on host and publishes stagedTargetSelection = Codex while cancel B is still in flight.
  stagedTargetSelection = { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
  hook.rerender()
  expect(hook.result.current?.selectedAgent).toBe('claude')
  expect(hook.result.current?.pendingSwitch).toBeNull()

  await act(async () => {
    resolveA({ ok: true })
    resolveB({ ok: true })
    await promiseA
    expect(await promiseB).toBe(true)
  })
  expect(hook.result.current?.selectedAgent).toBe('claude')
})
