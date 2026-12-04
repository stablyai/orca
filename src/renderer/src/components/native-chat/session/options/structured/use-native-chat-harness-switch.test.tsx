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
  installNativeChatComposerDraftBroadcast,
  nativeChatComposerDraftWritesSettled,
  resetNativeChatComposerDraftPersistenceForTests
} from '../../../drafts/native-chat-composer-draft-persistence'
import { structuredAgentSessionDraftScopeKey } from '../../../drafts/native-chat-draft-scope'
import {
  hydrateNativeChatComposerDrafts,
  resetNativeChatComposerDraftLoadForTests
} from '../../../drafts/native-chat-composer-draft-load'
import { resetNativeChatComposerDraftChannelForTests } from '../../../drafts/native-chat-composer-draft-broadcast'
import { deleteNativeChatComposerDraft } from '../../../drafts/native-chat-composer-draft-removal'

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
  resetNativeChatComposerDraftChannelForTests()
  localStorage.clear()
  setNativeChatComposerDraftStorageForTests(null)
})

/** A fresh window whose saved drafts have not loaded yet. */
function beforeLoad(): void {
  clearDraftMemoryForTests()
  resetNativeChatComposerDraftLoadForTests()
}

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

it('keeps a saved pick when the user typed before saved drafts loaded', async () => {
  ;(await pickCodex()).unmount()
  await nativeChatComposerDraftWritesSettled()
  const saved = new Map(disk.drafts)
  vi.resetModules()
  const storage = await import('../../../drafts/native-chat-composer-draft-storage')
  const restarted = storage.createMemoryNativeChatComposerDraftStorage()
  for (const [key, value] of saved) {
    restarted.drafts.set(key, value)
  }
  storage.setNativeChatComposerDraftStorageForTests(restarted)
  const store = await import('../../../drafts/native-chat-composer-draft-store')
  store.updateNativeChatComposerDraft(scope, { text: 'Typed early' }, 'immediate')
  const load = await import('../../../drafts/native-chat-composer-draft-load')
  await load.hydrateNativeChatComposerDrafts()
  const persistence = await import('../../../drafts/native-chat-composer-draft-persistence')
  await persistence.nativeChatComposerDraftWritesSettled()
  expect(restarted.drafts.get(scope)).toMatchObject({ text: 'Typed early', targetSelection: CODEX })
})

it("keeps another window's pick when this window saves unsaved text", async () => {
  installNativeChatComposerDraftBroadcast()
  updateNativeChatComposerDraft(scope, { text: 'Typing here' }, 'deferred')
  // Another window saves a pick for the same chat and announces it.
  await disk.write(scope, { text: '', images: [], savedAt: Date.now(), targetSelection: CODEX })
  const other = new BroadcastChannel('orca-native-chat-composer-drafts')
  other.postMessage({ scopeKey: scope })
  other.close()
  await vi.waitFor(() => expect(readNativeChatComposerDraft(scope).targetSelection).toEqual(CODEX))
  await nativeChatComposerDraftWritesSettled()
  await vi.waitFor(() =>
    expect(disk.drafts.get(scope)).toMatchObject({ text: 'Typing here', targetSelection: CODEX })
  )
})

it('drops the editor document when a kept pick holds a cleared draft', async () => {
  ;(await pickCodex()).unmount()
  const document = { type: 'doc', content: [{ type: 'paragraph' }] }
  updateNativeChatComposerDraft(scope, { text: 'Side question', document }, 'immediate')
  expect(clearNativeChatComposerDraftIfUnchanged(scope, readNativeChatComposerDraft(scope))).toBe(
    true
  )
  await nativeChatComposerDraftWritesSettled()
  expect(disk.drafts.get(scope)).toMatchObject({ text: '', targetSelection: CODEX })
  expect(disk.drafts.get(scope)?.document).toBeUndefined()
})

it("keeps an unchanged pick's identity when another window saves only text", async () => {
  ;(await pickCodex()).unmount()
  await nativeChatComposerDraftWritesSettled()
  installNativeChatComposerDraftBroadcast()
  const before = readNativeChatComposerDraft(scope).targetSelection
  await disk.write(scope, {
    text: 'From the other window',
    images: [],
    savedAt: Date.now(),
    targetSelection: { ...CODEX, modelLabel: 'GPT-6.2 Sol' }
  })
  const other = new BroadcastChannel('orca-native-chat-composer-drafts')
  other.postMessage({ scopeKey: scope })
  other.close()
  await vi.waitFor(() =>
    expect(readNativeChatComposerDraft(scope).text).toBe('From the other window')
  )
  expect(readNativeChatComposerDraft(scope).targetSelection).toBe(before)
})

it('drops a pick for the running agent even while a launch holds sends', async () => {
  ;(await pickCodex()).unmount()
  const hook = renderHook(() => useNativeChatHarnessSwitch({ ...args, transportEnabled: false }))
  await act(async () => {
    expect(await hook.result.current?.switchTo('claude')).toBe(true)
  })
  expect(readNativeChatComposerDraft(scope).targetSelection).toEqual({ agent: 'claude' })
})

it("keeps this window's newer unsaved pick over an older pick another window saved", async () => {
  installNativeChatComposerDraftBroadcast()
  disk.refuseWrites = true
  ;(await pickCodex()).unmount()
  disk.refuseWrites = false
  const later = structuredAgentSessionDraftScopeKey('later')
  await disk.write(later, { text: 'Later chat', images: [], savedAt: Date.now() })
  const other = new BroadcastChannel('orca-native-chat-composer-drafts')
  other.postMessage({ scopeKey: scope, pick: { agent: 'grok' }, at: Date.now() })
  // Delivered in order: once the later chat's save lands, the older pick was already handled.
  other.postMessage({ scopeKey: later })
  other.close()
  await vi.waitFor(() => expect(readNativeChatComposerDraft(later).text).toBe('Later chat'))
  expect(readNativeChatComposerDraft(scope).targetSelection).toMatchObject(CODEX)
})

it('keeps the saved pick when an early write is replayed from the unload journal', async () => {
  const savedAt = Date.now()
  await disk.write(scope, { text: '', images: [], savedAt, targetSelection: CODEX })
  localStorage.setItem(
    'orca:nativeChatComposerDraftJournal:v1',
    JSON.stringify([
      {
        scopeKey: scope,
        draft: { text: 'Typed early', images: [], savedAt: savedAt + 10 },
        at: savedAt + 10,
        run: 'an-earlier-run',
        keepsSavedPick: true
      }
    ])
  )
  beforeLoad()
  await hydrateNativeChatComposerDrafts()
  expect(readNativeChatComposerDraft(scope)).toMatchObject({
    text: 'Typed early',
    targetSelection: CODEX
  })
})

it('keeps a chat deleted while saved drafts load deleted', async () => {
  await disk.write(scope, {
    text: 'Saved',
    images: [],
    savedAt: Date.now(),
    targetSelection: CODEX
  })
  beforeLoad()
  let release = () => {}
  const loaded = new Promise<void>((resolve) => (release = resolve))
  setNativeChatComposerDraftStorageForTests({
    ...disk,
    loadAll: () => {
      const snapshot = new Map(disk.drafts)
      return loaded.then(() => snapshot)
    }
  })
  const hydrating = hydrateNativeChatComposerDrafts()
  updateNativeChatComposerDraft(scope, { text: 'Typed early' }, 'immediate')
  deleteNativeChatComposerDraft(scope)
  release()
  await hydrating
  await nativeChatComposerDraftWritesSettled()
  expect(readNativeChatComposerDraft(scope).targetSelection).toBeUndefined()
  expect(disk.drafts.has(scope)).toBe(false)
})

it("never lets another window's older saved pick replace this window's newer one", async () => {
  installNativeChatComposerDraftBroadcast()
  ;(await pickCodex()).unmount()
  await nativeChatComposerDraftWritesSettled()
  updateNativeChatComposerDraft(scope, { text: 'Typing here' }, 'deferred')
  const later = structuredAgentSessionDraftScopeKey('later')
  await disk.write(later, { text: 'Later chat', images: [], savedAt: Date.now() })
  const other = new BroadcastChannel('orca-native-chat-composer-drafts')
  // Saved by the other window before this window saved Codex, and delivered only now.
  other.postMessage({ scopeKey: scope, pick: { agent: 'grok' }, at: 1 })
  other.postMessage({ scopeKey: later })
  other.close()
  await vi.waitFor(() => expect(readNativeChatComposerDraft(later).text).toBe('Later chat'))
  expect(readNativeChatComposerDraft(scope).targetSelection).toMatchObject(CODEX)
})

it('keeps the saved pick when text typed before the load is erased', async () => {
  await disk.write(scope, { text: '', images: [], savedAt: Date.now(), targetSelection: CODEX })
  beforeLoad()
  updateNativeChatComposerDraft(scope, { text: 'hello' }, 'immediate')
  updateNativeChatComposerDraft(scope, { text: '' }, 'immediate')
  await hydrateNativeChatComposerDrafts()
  await nativeChatComposerDraftWritesSettled()
  expect(readNativeChatComposerDraft(scope).targetSelection).toEqual(CODEX)
  expect(disk.drafts.get(scope)).toMatchObject({ targetSelection: CODEX })
})

it('keeps the saved pick when an early removal is replayed from the unload journal', async () => {
  const savedAt = Date.now()
  await disk.write(scope, { text: '', images: [], savedAt, targetSelection: CODEX })
  localStorage.setItem(
    'orca:nativeChatComposerDraftJournal:v1',
    JSON.stringify([
      {
        scopeKey: scope,
        draft: null,
        at: savedAt + 10,
        run: 'an-earlier-run',
        keepsSavedPick: true
      }
    ])
  )
  beforeLoad()
  await hydrateNativeChatComposerDrafts()
  expect(readNativeChatComposerDraft(scope).targetSelection).toEqual(CODEX)
})
