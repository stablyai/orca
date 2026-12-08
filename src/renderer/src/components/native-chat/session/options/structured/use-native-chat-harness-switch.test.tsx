// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  resetClientAppVersionForTests,
  useNativeChatHarnessSwitch
} from './use-native-chat-harness-switch'
import {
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

const { released, remoteCapability, hostStatusEntry, clientVersion } = vi.hoisted(() => ({
  released: vi.fn(() => true),
  remoteCapability: vi.fn<() => 'supported' | 'unsupported' | 'unknown'>(() => 'unknown'),
  hostStatusEntry: vi.fn<() => { status?: { appVersion?: string } | null } | undefined>(
    () => undefined
  ),
  clientVersion: vi.fn<() => Promise<string>>(() => Promise.resolve('1.4.295'))
}))

vi.mock(
  '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({
    isAgentSessionProviderSwitchReleased: released
  })
)

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: remoteCapability
}))

vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeHostStatusViewSelector: (
    environmentId: string | null | undefined,
    select: (entry: { status?: { appVersion?: string } | null } | undefined) => unknown
  ) => select(environmentId ? hostStatusEntry() : undefined)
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
  resetClientAppVersionForTests()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { updater: { getVersion: clientVersion } }
  })
  await hydrateNativeChatComposerDrafts()
})

afterEach(() => {
  cleanup()
  released.mockReturnValue(true)
  remoteCapability.mockReturnValue('unknown')
  hostStatusEntry.mockReturnValue(undefined)
  clientVersion.mockReset()
  clientVersion.mockResolvedValue('1.4.295')
  resetClientAppVersionForTests()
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

it('stops applying a stamped pick once the chat moves to another agent', async () => {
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
})

it('keeps switching unavailable when the gate is off', async () => {
  released.mockReturnValue(false)
  const hook = renderHook(() => useNativeChatHarnessSwitch(args))
  await act(async () => {
    expect(await hook.result.current?.switchTo('codex')).toBe(false)
  })
  expect(hook.result.current?.targetSelection).toBeUndefined()
})

it('drops a pick saved with switching on once it is off, so a cleared draft is deleted as before', async () => {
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
  expect(draft.targetSelection).toBeUndefined()
  expect(store.clearNativeChatComposerDraftIfUnchanged(scope, draft)).toBe(true)
  const persistence = await import('../../../drafts/native-chat-composer-draft-persistence')
  await persistence.nativeChatComposerDraftWritesSettled()
  expect(restarted.drafts.has(scope)).toBe(false)
})

const remoteArgs = {
  ...args,
  target: { kind: 'environment' as const, environmentId: 'env-old' }
}

it('marks an older unsupported remote host as host-outdated with no targetSelection or draft writes', async () => {
  remoteCapability.mockReturnValue('unsupported')
  hostStatusEntry.mockReturnValue({ status: { appVersion: '1.4.294' } })
  clientVersion.mockResolvedValue('1.4.295')
  const hook = renderHook(() => useNativeChatHarnessSwitch(remoteArgs))
  await waitFor(() => {
    expect(hook.result.current?.unavailable).toEqual({
      environmentId: 'env-old',
      reason: 'host-outdated'
    })
  })
  const control = hook.result.current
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

it('marks a same-version or newer unsupported remote host as host-off with no targetSelection', async () => {
  remoteCapability.mockReturnValue('unsupported')
  hostStatusEntry.mockReturnValue({ status: { appVersion: '1.4.295' } })
  clientVersion.mockResolvedValue('1.4.295')
  const hook = renderHook(() => useNativeChatHarnessSwitch(remoteArgs))
  await waitFor(() => {
    expect(clientVersion).toHaveBeenCalledTimes(1)
  })
  expect(hook.result.current?.unavailable).toEqual({
    environmentId: 'env-old',
    reason: 'host-off'
  })
  expect(hook.result.current?.targetSelection).toBeUndefined()
})

it('marks a remote host with unknown capability as host-unreachable with no targetSelection', () => {
  remoteCapability.mockReturnValue('unknown')
  const hook = renderHook(() => useNativeChatHarnessSwitch(remoteArgs))
  expect(hook.result.current?.unavailable).toEqual({
    environmentId: 'env-old',
    reason: 'host-unreachable'
  })
  expect(hook.result.current?.targetSelection).toBeUndefined()
})

it('returns null on a remote host when the release flag is off', () => {
  remoteCapability.mockReturnValue('unsupported')
  released.mockReturnValue(false)
  const gated = renderHook(() => useNativeChatHarnessSwitch(remoteArgs))
  expect(gated.result.current).toBeNull()
})
