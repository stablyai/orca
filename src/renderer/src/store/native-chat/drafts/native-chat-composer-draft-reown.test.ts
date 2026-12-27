import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { reownNativeChatComposerDraft } from './native-chat-composer-draft-reown'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { insertNativeChatComposerDraftText } from './native-chat-composer-draft-insertion'
import { deleteNativeChatComposerDraftsOwnedBy } from './native-chat-composer-draft-removal'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests,
  type NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'
import {
  records,
  setNativeChatComposerDraftOwnerResolver
} from './native-chat-composer-draft-memory'
import {
  addNativeChatPendingAttachment,
  clearNativeChatPendingAttachments,
  dropNativeChatPendingAttachmentsOwnedBy,
  nativeChatPendingAttachmentSnapshot,
  settleNativeChatPendingAttachment
} from '../attachments/native-chat-pending-attachment-cache'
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
    clearNativeChatPendingAttachments(scope)
    clearNativeChatComposerDraftsForTests()
  })

  it('settles an image still saving under the new owner, even with no draft yet', async () => {
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
    // The paste happened in the old project; the chat's tab has closed since.
    setNativeChatComposerDraftOwnerResolver(() => OLD)
    addNativeChatPendingAttachment(scope, { id: 'image-1', path: '', pending: true })
    setNativeChatComposerDraftOwnerResolver(() => undefined)

    reownNativeChatComposerDraft(scope, NEW)
    // Removing the old project must not drop the moved chat's image.
    dropNativeChatPendingAttachmentsOwnedBy(OLD)
    expect(nativeChatPendingAttachmentSnapshot(scope)).toHaveLength(1)

    expect(settleNativeChatPendingAttachment(scope, 'image-1', '/tmp/image-1.png')).toBe(true)
    expect(records.get(scope)?.owner).toEqual(NEW)
    deleteNativeChatComposerDraftsOwnedBy(OLD)
    expect(readNativeChatComposerDraft(scope).images).toEqual([
      { id: 'image-1', path: '/tmp/image-1.png' }
    ])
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

  it('saves the new owner of a draft not loaded yet, before the load lands', async () => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    storage.drafts.set(scope, { text: 'half a thought', images: [], savedAt: 1, owner: OLD })
    storage.loadAll = () => new Promise(() => {})
    setNativeChatComposerDraftStorageForTests(storage)
    void hydrateNativeChatComposerDrafts()

    // The window may close before the load lands; storage must already name the new owner.
    reownNativeChatComposerDraft(scope, NEW)
    await Promise.resolve()

    expect(storage.drafts.get(scope)).toEqual({
      text: 'half a thought',
      images: [],
      savedAt: 1,
      owner: NEW
    })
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

  it('keeps the new owner when an insert made under the old one replays into the load', async () => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    storage.drafts.set(scope, { text: 'saved', images: [], savedAt: 1, owner: OLD })
    let land = (): void => {}
    const landed = new Promise<void>((resolve) => {
      land = resolve
    })
    storage.loadAll = () => {
      const read = new Map(storage.drafts)
      return landed.then(() => read)
    }
    setNativeChatComposerDraftStorageForTests(storage)
    const loading = hydrateNativeChatComposerDrafts()

    // A file reference settling in the old project names its owner.
    insertNativeChatComposerDraftText(scope, 'ref', { owner: OLD, draftOnly: true })
    reownNativeChatComposerDraft(scope, NEW)
    land()
    await loading
    await Promise.resolve()

    expect(records.get(scope)?.owner).toEqual(NEW)
    deleteNativeChatComposerDraftsOwnedBy(OLD)
    expect(readNativeChatComposerDraft(scope).text).toContain('saved')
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
