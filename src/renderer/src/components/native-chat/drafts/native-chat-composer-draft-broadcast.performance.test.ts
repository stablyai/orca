// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from './native-chat-composer-draft-storage'
import { installNativeChatComposerDraftBroadcast } from './native-chat-composer-draft-persistence'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { structuredAgentSessionDraftScopeKey } from './native-chat-draft-scope'

vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

afterEach(() => clearNativeChatComposerDraftsForTests())

// #56553: a window with unsaved text takes another window's saved pick from the message, never
// re-reading and parsing the whole stored draft for it.
it.each([1, 4])('reads no storage for %i pick broadcasts into unsaved text', async (count) => {
  const disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
  await hydrateNativeChatComposerDrafts()
  installNativeChatComposerDraftBroadcast()
  const scope = structuredAgentSessionDraftScopeKey('session')
  updateNativeChatComposerDraft(scope, { text: 'Typing here' }, 'deferred')
  const reads = vi.spyOn(disk, 'read')
  const other = new BroadcastChannel('orca-native-chat-composer-drafts')
  for (let index = 0; index < count; index++) {
    other.postMessage({ scopeKey: scope, pick: { agent: 'codex' }, at: 1_800_000_000_000 })
  }
  other.close()
  await vi.waitFor(() =>
    expect(readNativeChatComposerDraft(scope).targetSelection).toEqual({ agent: 'codex' })
  )
  expect(reads).toHaveBeenCalledTimes(0)
})
