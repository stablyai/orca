// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNativeChatHarnessSwitch } from './use-native-chat-harness-switch'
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
const scope = structuredAgentSessionDraftScopeKey(args.sessionId)
const CODEX = { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
let disk: ReturnType<typeof createMemoryNativeChatComposerDraftStorage>

beforeEach(async () => {
  disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
  resetNativeChatComposerDraftLoadForTests()
  await hydrateNativeChatComposerDrafts()
})

afterEach(() => {
  cleanup()
  released.mockReturnValue(true)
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
  // A card queued after the pick back must return to Claude once the Codex card switched the chat.
  expect(hook.result.current?.targetSelection).toEqual({ agent: 'claude' })
  expect(hook.result.current?.pickedTargetSelection).toBeUndefined()
  expect(readNativeChatComposerDraft(scope).targetSelection?.agent).toBe('claude')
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

it('saves a run of rail picks 300 ms apart once after the lone first pick, and keeps the last', async () => {
  vi.useFakeTimers()
  try {
    const hook = renderHook(() => useNativeChatHarnessSwitch(args))
    const write = vi.spyOn(disk, 'write')
    for (let pick = 0; pick < 20; pick += 1) {
      await act(async () => {
        await hook.result.current?.switchTo(pick % 2 ? 'claude' : 'codex')
      })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300)
      })
    }
    // The first pick saves now; the 19 that replaced it wait on one save restarted by each.
    expect(write.mock.calls.length).toBe(1)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(write.mock.calls.length).toBe(2)
    expect(disk.drafts.get(scope)?.targetSelection?.agent).toBe('claude')
    hook.unmount()
  } finally {
    vi.useRealTimers()
  }
})
