// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useNativeChatHarnessSwitch } from './use-native-chat-harness-switch'
import {
  clearNativeChatComposerTargetSelectionIfUnchanged,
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

beforeEach(() => {
  disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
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

it('keeps the pick when a send clears the text, until the host accepts it', async () => {
  const hook = await pickCodex()
  act(() => {
    updateNativeChatComposerDraft(scope, { text: 'hello' }, 'immediate')
    updateNativeChatComposerDraft(scope, { text: '', images: [] }, 'immediate')
  })
  expect(hook.result.current?.targetSelection).toEqual(CODEX)
  // A pick made after the send left is not the one the host accepted.
  act(() => clearNativeChatComposerTargetSelectionIfUnchanged(scope, { agent: 'gemini' }))
  expect(hook.result.current?.targetSelection).toEqual(CODEX)
  act(() => clearNativeChatComposerTargetSelectionIfUnchanged(scope, CODEX))
  expect(hook.result.current?.targetSelection).toBeUndefined()
  expect(readNativeChatComposerDraft(scope).targetSelection).toBeUndefined()
})

it('clears the target when switching back to the current agent before send', async () => {
  const hook = await pickCodex()
  expect(hook.result.current?.targetSelection).toEqual(CODEX)
  await act(async () => {
    await hook.result.current?.switchTo('claude')
  })
  expect(hook.result.current?.targetSelection).toBeUndefined()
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
