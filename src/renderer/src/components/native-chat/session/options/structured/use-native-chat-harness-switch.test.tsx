// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNativeChatHarnessSwitch } from './use-native-chat-harness-switch'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../../drafts/native-chat-composer-draft-store'
import { clearDraftMemoryForTests } from '../../../drafts/native-chat-composer-draft-memory'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '../../../drafts/native-chat-composer-draft-storage'
import {
  nativeChatComposerDraftWritesSettled,
  resetNativeChatComposerDraftPersistenceForTests
} from '../../../drafts/native-chat-composer-draft-persistence'
import { structuredAgentSessionDraftScopeKey } from '../../../drafts/native-chat-draft-scope'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from '../../../drafts/native-chat-composer-draft-load'

import {
  AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY,
  AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY
} from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'

const { released, remoteCapability, callSession, hostStatusSelector, clientVersion } = vi.hoisted(
  () => ({
    released: vi.fn(() => true),
    remoteCapability: vi.fn<
      (target: unknown, capability: string) => 'supported' | 'unsupported' | 'unknown'
    >(() => 'unknown'),
    callSession: vi.fn<
      (target: unknown, method: string, params?: unknown) => Promise<{ ok: boolean }>
    >(() => Promise.resolve({ ok: true })),
    hostStatusSelector: vi.fn(() => null),
    clientVersion: vi.fn<() => Promise<string>>(() => Promise.resolve('1.4.295'))
  })
)

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({
    isAgentSessionProviderSwitchReleased: released
  })
)

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: remoteCapability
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
  clientVersion.mockReset()
  clientVersion.mockResolvedValue('1.4.295')
  clearDraftMemoryForTests()
  resetNativeChatComposerDraftPersistenceForTests()
  setNativeChatComposerDraftStorageForTests(null)
})

async function pickCodex() {
  const hook = renderHook(() => useNativeChatHarnessSwitch(args))
  await act(async () => {
    await hook.result.current?.switchTo('codex', CODEX.options, 'GPT-6.2 Sol')
  })
  return hook
}

it('keeps the pick when the composer remounts', async () => {
  ;(await pickCodex()).unmount()
  const again = renderHook(() => useNativeChatHarnessSwitch(args))
  expect(again.result.current?.targetSelection).toEqual(CODEX)
  expect(again.result.current?.targetModelLabel).toBe('GPT-6.2 Sol')
})

it('keeps the pick across a restart', async () => {
  ;(await pickCodex()).unmount()
  await nativeChatComposerDraftWritesSettled()
  const saved = new Map(disk.drafts)
  // A restart: every module fresh, with only what the draft storage saved.
  vi.resetModules()
  const storage = await import('../../../drafts/native-chat-composer-draft-storage')
  const restarted = storage.createMemoryNativeChatComposerDraftStorage()
  for (const [key, value] of saved) {
    restarted.drafts.set(key, value)
  }
  storage.setNativeChatComposerDraftStorageForTests(restarted)
  const load = await import('../../../drafts/native-chat-composer-draft-load')
  await load.hydrateNativeChatComposerDrafts()
  const testing = await import('@testing-library/react')
  const fresh = await import('./use-native-chat-harness-switch')
  const again = testing.renderHook(() => fresh.useNativeChatHarnessSwitch(args))
  expect(again.result.current?.targetSelection).toEqual(CODEX)
  again.unmount()
})

it('refuses a pick before saved drafts load, so the saved text survives', async () => {
  updateNativeChatComposerDraft(scope, { text: 'Review the migration' }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  const saved = new Map(disk.drafts)
  vi.resetModules()
  const storage = await import('../../../drafts/native-chat-composer-draft-storage')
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
  const load = await import('../../../drafts/native-chat-composer-draft-load')
  await load.hydrateNativeChatComposerDrafts()
  const store = await import('../../../drafts/native-chat-composer-draft-store')
  expect(store.readNativeChatComposerDraft(scope).text).toBe('Review the migration')
  hook.unmount()
})

it('refuses a pick after every draft load failed, so the saved text survives', async () => {
  vi.useFakeTimers()
  try {
    resetNativeChatComposerDraftPersistenceForTests()
    resetNativeChatComposerDraftLoadForTests()
    disk.drafts.set(scope, { text: 'Review the migration', images: [], savedAt: 1 })
    const failing = { ...disk, loadAll: () => Promise.reject(new Error('unreadable')) }
    setNativeChatComposerDraftStorageForTests(failing)
    void hydrateNativeChatComposerDrafts()
    await vi.runAllTimersAsync()
    setNativeChatComposerDraftStorageForTests(disk)
    const hook = renderHook(() => useNativeChatHarnessSwitch(args))
    let accepted: boolean | undefined
    await act(async () => {
      accepted = await hook.result.current?.switchTo('codex', CODEX.options)
    })
    expect(accepted).toBe(false)
    expect(disk.drafts.get(scope)?.text).toBe('Review the migration')
  } finally {
    vi.useRealTimers()
  }
})

it('keeps the pick after a send clears the text', async () => {
  const hook = await pickCodex()
  act(() => {
    updateNativeChatComposerDraft(scope, { text: 'hello' }, 'immediate')
    updateNativeChatComposerDraft(scope, { text: '', images: [] }, 'immediate')
  })
  expect(hook.result.current?.targetSelection).toEqual(CODEX)
})

it('sends the chat agent explicitly, before any pick and after a pick back', async () => {
  const idle = renderHook(() => useNativeChatHarnessSwitch(args))
  expect(idle.result.current?.targetSelection).toEqual({ agent: 'claude' })
  idle.unmount()
  const hook = await pickCodex()
  await act(async () => {
    await hook.result.current?.switchTo('claude', { model: 'opus' })
  })
  // Picking back to the running agent clears the stored pick; sends still carry the active agent by default.
  expect(hook.result.current?.targetSelection).toEqual({ agent: 'claude' })
  expect(hook.result.current?.pickedTargetSelection).toBeUndefined()
  expect(readNativeChatComposerDraft(scope).targetSelection).toBeUndefined()
})

it('invalidates a stamped pick once the chat moves to another agent, even if it later returns', async () => {
  let activeAgent = 'claude'
  const hook = renderHook(() => useNativeChatHarnessSwitch({ ...args, activeAgent }))
  await act(async () => {
    await hook.result.current?.switchTo('codex', CODEX.options, 'GPT-6.2 Sol')
  })
  expect(hook.result.current?.pendingSwitch?.agent).toBe('codex')

  activeAgent = 'antigravity'
  hook.rerender()
  expect(hook.result.current?.pendingSwitch).toBeNull()
  expect(hook.result.current?.targetSelection).toEqual({ agent: 'antigravity' })
  expect(readNativeChatComposerDraft(scope).targetSelection).toBeUndefined()

  activeAgent = 'claude'
  hook.rerender()
  expect(hook.result.current?.pendingSwitch).toBeNull()
  expect(hook.result.current?.targetSelection).toEqual({ agent: 'claude' })
  expect(readNativeChatComposerDraft(scope).targetSelection).toBeUndefined()
})

it('keeps switching unavailable when the gate is off', async () => {
  released.mockReturnValue(false)
  const hook = renderHook(() => useNativeChatHarnessSwitch(args))
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex')).toBe(false)
  })
  expect(hook.result.current?.targetSelection).toBeUndefined()
})

it('keeps a saved pick in storage when the gate is off, while an ordinary chat ignores it', async () => {
  ;(await pickCodex()).unmount()
  updateNativeChatComposerDraft(scope, { text: 'Hello' }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  const saved = new Map(disk.drafts)
  released.mockReturnValue(false)
  vi.resetModules()
  const storage = await import('../../../drafts/native-chat-composer-draft-storage')
  const restarted = storage.createMemoryNativeChatComposerDraftStorage()
  for (const [key, value] of saved) {
    restarted.drafts.set(key, value)
  }
  storage.setNativeChatComposerDraftStorageForTests(restarted)
  const load = await import('../../../drafts/native-chat-composer-draft-load')
  await load.hydrateNativeChatComposerDrafts()
  const store = await import('../../../drafts/native-chat-composer-draft-store')
  const draft = store.readNativeChatComposerDraft(scope)
  expect(draft).toMatchObject({ text: 'Hello' })
  expect(draft.targetSelection).toMatchObject({ agent: 'codex' })
})

it('drops a saved pick from an ordinary chat once the gate is off, so a cleared draft is deleted', async () => {
  ;(await pickCodex()).unmount()
  updateNativeChatComposerDraft(scope, { text: 'Hello' }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  released.mockReturnValue(false)
  renderHook(() => useNativeChatHarnessSwitch(args))
  const draft = readNativeChatComposerDraft(scope)
  expect(draft).toMatchObject({ text: 'Hello' })
  expect(draft.targetSelection).toBeUndefined()
  expect(clearNativeChatComposerDraftIfUnchanged(scope, draft)).toBe(true)
  await nativeChatComposerDraftWritesSettled()
  expect(disk.drafts.has(scope)).toBe(false)
})

it('keeps a bot chat pick once the gate is off', async () => {
  ;(await pickCodex()).unmount()
  released.mockReturnValue(false)
  renderHook(() => useNativeChatHarnessSwitch({ ...args, allowProviderSwitch: true }))
  expect(readNativeChatComposerDraft(scope).targetSelection).toMatchObject({ agent: 'codex' })
})

const remoteArgs = {
  ...args,
  target: { kind: 'environment' as const, environmentId: 'env-old' }
}

it('marks an unsupported remote host as host-unsupported with 0 extra host-status subscriptions or version IPC while closed', async () => {
  remoteCapability.mockReturnValue('unsupported')
  const hook = renderHook(() => useNativeChatHarnessSwitch(remoteArgs))
  const control = hook.result.current
  expect(control?.unavailable).toEqual({
    environmentId: 'env-old',
    reason: 'host-unsupported'
  })
  expect(hostStatusSelector).not.toHaveBeenCalled()
  expect(clientVersion).not.toHaveBeenCalled()
  expect(control?.selectedAgent).toBe('claude')
  expect(control?.pendingSwitch).toBeNull()
  expect(control?.targetSelection).toBeUndefined()
  expect(control?.pickedTargetSelection).toBeUndefined()
  await act(async () => {
    expect(await control?.switchTo('codex', CODEX.options, 'GPT-6.2 Sol')).toBe(false)
    expect(await control?.switchTo('claude', { model: 'opus' })).toBe(true)
  })
  await nativeChatComposerDraftWritesSettled()
  expect(readNativeChatComposerDraft(scope).targetSelection).toBeUndefined()
  expect(disk.drafts.has(scope)).toBe(false)
})

it('marks a remote host with unknown capability as host-unreachable with no targetSelection', () => {
  remoteCapability.mockReturnValue('unknown')
  const hook = renderHook(() => useNativeChatHarnessSwitch(remoteArgs))
  expect(hook.result.current?.unavailable).toEqual({
    environmentId: 'env-old',
    reason: 'host-unreachable'
  })
  expect(hostStatusSelector).not.toHaveBeenCalled()
  expect(clientVersion).not.toHaveBeenCalled()
  expect(hook.result.current?.targetSelection).toBeUndefined()
})

it('returns null on a remote host when the release flag is off', () => {
  remoteCapability.mockReturnValue('unsupported')
  released.mockReturnValue(false)
  const gated = renderHook(() => useNativeChatHarnessSwitch(remoteArgs))
  expect(gated.result.current).toBeNull()
})

it('calls agentSession.setTargetSelection on capable hosts and reverts optimistic pick on refusal', async () => {
  const hook = renderHook(() => useNativeChatHarnessSwitch(args))
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex', CODEX.options, 'GPT-6.2 Sol')).toBe(true)
  })
  expect(callSession).toHaveBeenCalledWith(
    args.target,
    'agentSession.setTargetSelection',
    expect.objectContaining({
      targetSelection: CODEX
    })
  )

  callSession.mockResolvedValueOnce({ ok: false })
  await act(async () => {
    expect(await hook.result.current?.switchTo('antigravity')).toBe(false)
  })
  // Reverted back to the previous pick when the host refused.
  expect(hook.result.current?.selectedAgent).toBe('codex')
  expect(hook.result.current?.targetSelection).toEqual(CODEX)
})

it('derives pendingSwitch from statusSummary.stagedTargetSelection across windows/reloads', () => {
  const hook = renderHook(() =>
    useNativeChatHarnessSwitch({
      ...args,
      stagedTargetSelection: { agent: 'antigravity', options: { model: 'gemini-4-neon-medium' } }
    })
  )
  expect(hook.result.current?.pendingSwitch).toEqual({
    agent: 'antigravity',
    model: 'gemini-4-neon-medium'
  })
  expect(hook.result.current?.selectedAgent).toBe('antigravity')
})

it('falls back to local draft without calling setTargetSelection on older .v2 remote hosts', async () => {
  remoteCapability.mockImplementation((_target, capability) =>
    capability === AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY
      ? 'supported'
      : capability === AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY
        ? 'unsupported'
        : 'unknown'
  )
  const hook = renderHook(() => useNativeChatHarnessSwitch(remoteArgs))
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex', CODEX.options, 'GPT-6.2 Sol')).toBe(true)
  })
  expect(callSession).not.toHaveBeenCalled()
  expect(hook.result.current?.targetSelection).toEqual(CODEX)
})

it('treats authoritative stagedTargetSelection: null as ground truth over stale localStorage on mount and clears it', async () => {
  // Seed stale localStorage pick while unmounted.
  ;(await pickCodex()).unmount()
  expect(readNativeChatComposerDraft(scope).targetSelection?.agent).toBe('codex')

  const reopened = renderHook(() =>
    useNativeChatHarnessSwitch({ ...args, stagedTargetSelection: null })
  )
  expect(reopened.result.current?.pendingSwitch).toBeNull()
  expect(reopened.result.current?.selectedAgent).toBe('claude')
  expect(reopened.result.current?.targetSelection).toEqual({ agent: 'claude' })
  expect(readNativeChatComposerDraft(scope).targetSelection).toBeUndefined()
})

it('shows in-flight optimistic switch-back and re-pick immediately over stale hostStaged', async () => {
  let resolveBack: (value: { ok: boolean }) => void = () => {}
  callSession.mockImplementationOnce(
    () =>
      new Promise<{ ok: boolean }>((resolve) => {
        resolveBack = resolve
      })
  )
  const hook = renderHook(() =>
    useNativeChatHarnessSwitch({ ...args, stagedTargetSelection: CODEX })
  )
  expect(hook.result.current?.selectedAgent).toBe('codex')

  let backPromise: Promise<boolean> | undefined
  act(() => {
    backPromise = hook.result.current?.switchTo('claude')
  })
  expect(hook.result.current?.selectedAgent).toBe('claude')
  expect(hook.result.current?.pendingSwitch).toBeNull()

  await act(async () => {
    resolveBack({ ok: true })
    expect(await backPromise).toBe(true)
  })
})

it('ignores out-of-order earlier switchTo RPC failure so it does not clobber a newer pick', async () => {
  let resolveFirst: (value: { ok: boolean }) => void = () => {}
  callSession
    .mockImplementationOnce(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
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
    resolveFirst({ ok: false })
    expect(await firstPromise).toBe(false)
  })
  expect(hook.result.current?.selectedAgent).toBe('antigravity')
  expect(readNativeChatComposerDraft(scope).targetSelection?.agent).toBe('antigravity')
})

it('keeps in-flight optimistic switch-back when an unrelated status re-parse creates a new equal stagedTargetSelection object', async () => {
  let resolveBack: (value: { ok: boolean }) => void = () => {}
  callSession.mockImplementationOnce(
    () =>
      new Promise<{ ok: boolean }>((resolve) => {
        resolveBack = resolve
      })
  )
  let stagedTargetSelection: typeof CODEX | null = {
    agent: 'codex',
    options: { model: 'gpt-6.2-sol' }
  }
  const hook = renderHook(() => useNativeChatHarnessSwitch({ ...args, stagedTargetSelection }))
  let backPromise: Promise<boolean> | undefined
  act(() => {
    backPromise = hook.result.current?.switchTo('claude')
  })
  expect(hook.result.current?.selectedAgent).toBe('claude')

  // Simulate unrelated status update (phase/stopping/optionStamp) re-parsing a fresh equal object.
  stagedTargetSelection = { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
  hook.rerender()
  expect(hook.result.current?.selectedAgent).toBe('claude')
  expect(hook.result.current?.pendingSwitch).toBeNull()

  await act(async () => {
    resolveBack({ ok: true })
    expect(await backPromise).toBe(true)
  })
})

it('does not let an earlier in-flight request publishing Codex override a newer in-flight cancel to Claude', async () => {
  let resolveA: (value: { ok: boolean }) => void = () => {}
  let resolveB: (value: { ok: boolean }) => void = () => {}
  callSession
    .mockImplementationOnce(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
          resolveA = resolve
        })
    )
    .mockImplementationOnce(
      () =>
        new Promise<{ ok: boolean }>((resolve) => {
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

it('preserves hidePendingSwitchNotice on the unavailable remote-host branch', () => {
  remoteCapability.mockReturnValue('unknown')
  const remoteTarget = { kind: 'environment' as const, environmentId: 'env-offline' }
  const hook = renderHook(
    ({ hide }: { hide: boolean }) =>
      useNativeChatHarnessSwitch({
        ...args,
        target: remoteTarget,
        hidePendingSwitchNotice: hide
      }),
    { initialProps: { hide: true } }
  )
  expect(hook.result.current?.unavailable).toEqual({
    environmentId: 'env-offline',
    reason: 'host-unreachable'
  })
  expect(hook.result.current?.hidePendingSwitchNotice).toBe(true)

  hook.rerender({ hide: false })
  expect(hook.result.current?.unavailable).toEqual({
    environmentId: 'env-offline',
    reason: 'host-unreachable'
  })
  expect(hook.result.current?.hidePendingSwitchNotice).toBeUndefined()
})
