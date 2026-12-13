import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  readNativeChatComposerDraft,
  reownNativeChatComposerDraft
} from './native-chat-composer-draft-store'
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
})
