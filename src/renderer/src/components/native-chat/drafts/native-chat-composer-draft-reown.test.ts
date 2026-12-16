import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { reownNativeChatComposerDraft } from './native-chat-composer-draft-reown'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { deleteNativeChatComposerDraftsOwnedBy } from './native-chat-composer-draft-removal'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests,
  type NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'
import { records } from './native-chat-composer-draft-memory'
import { structuredAgentSessionDraftScopeKey } from './native-chat-draft-scope'

const OLD: NativeChatComposerDraftOwner = {
  workspaceId: 'repo-1::/code/a',
  executionHostId: LOCAL_EXECUTION_HOST_ID
}
const NEW: NativeChatComposerDraftOwner = {
  workspaceId: 'repo-2::/code/b',
  executionHostId: LOCAL_EXECUTION_HOST_ID
}

describe('re-owning a moved chat draft', () => {
  const scope = structuredAgentSessionDraftScopeKey('session-1')

  beforeEach(() => {
    clearNativeChatComposerDraftsForTests()
  })

  afterEach(() => {
    clearNativeChatComposerDraftsForTests()
  })

  it('keeps the new owner when the move lands before saved drafts load', async () => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    storage.drafts.set(scope, { text: 'half a thought', images: [], savedAt: 1, owner: OLD })
    setNativeChatComposerDraftStorageForTests(storage)

    reownNativeChatComposerDraft(scope, NEW)
    await hydrateNativeChatComposerDrafts()

    expect(records.get(scope)?.owner).toEqual(NEW)
    // Removing the old project must not take the moved chat's draft with it.
    deleteNativeChatComposerDraftsOwnedBy(OLD)
    expect(readNativeChatComposerDraft(scope).text).toBe('half a thought')
  })

  it('keeps saved text the load has not brought in when a chat with appended text moves', async () => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    storage.drafts.set(scope, { text: 'saved', images: [], savedAt: 1, owner: OLD })
    let land = (): void => {}
    const landed = new Promise<void>((resolve) => {
      land = resolve
    })
    storage.loadAll = () => {
      // The load reads storage now and lands later.
      const read = new Map(storage.drafts)
      return landed.then(() => read)
    }
    setNativeChatComposerDraftStorageForTests(storage)
    const loading = hydrateNativeChatComposerDrafts()

    // Memory holds only the handed-back text; storage holds both.
    appendToNativeChatComposerDraft(scope, { text: 'handed back' }, OLD)
    reownNativeChatComposerDraft(scope, NEW)
    land()
    await loading
    await Promise.resolve()

    for (const draft of [readNativeChatComposerDraft(scope), storage.drafts.get(scope)]) {
      expect(draft?.text).toContain('saved')
      expect(draft?.text).toContain('handed back')
    }
    expect(records.get(scope)?.owner).toEqual(NEW)
    expect(storage.drafts.get(scope)?.owner).toEqual(NEW)
  })

  it('does not mark text whose save failed as saved when the chat moves before the load', async () => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    storage.drafts.set(scope, { text: 'saved', images: [], savedAt: 1, owner: OLD })
    storage.loadAll = () => new Promise(() => {})
    setNativeChatComposerDraftStorageForTests(storage)
    void hydrateNativeChatComposerDrafts()

    storage.refuseWrites = true
    appendToNativeChatComposerDraft(scope, { text: 'handed back' }, OLD)
    await Promise.resolve()
    storage.refuseWrites = false
    reownNativeChatComposerDraft(scope, NEW)
    await Promise.resolve()

    // Only the owner changed. A newer save time would make the journal drop the unsaved text.
    expect(storage.drafts.get(scope)).toEqual({ text: 'saved', images: [], savedAt: 1, owner: NEW })
  })
})
