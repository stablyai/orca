// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import {
  addNativeChatPendingAttachment,
  dropNativeChatPendingAttachmentsForTab,
  settleNativeChatPendingAttachment
} from '../attachments/chips/native-chat-pending-attachment-cache'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { moveNativeChatPaneDraft } from './native-chat-composer-draft-move'
import { nativeChatComposerDraftWritesSettled } from './native-chat-composer-draft-persistence'
import { deleteNativeChatComposerDraftsForTab } from './native-chat-composer-draft-removal'
import { appendToNativeChatComposerDraft } from './native-chat-composer-draft-store'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from './native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'

const from = 'old:11111111-1111-4111-8111-111111111111'
const to = 'new:11111111-1111-4111-8111-111111111111'

afterEach(() => {
  clearNativeChatComposerDraftsForTests()
  localStorage.clear()
})

it('keeps an unread draft and a pending paste when its former tab closes', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(from, { text: 'Waiting', images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)
  const loading = hydrateNativeChatComposerDrafts()
  appendToNativeChatComposerDraft(from, { text: 'Early addition' })
  addNativeChatPendingAttachment(from, { id: 'paste', path: '', pending: true })
  moveNativeChatPaneDraft(from, to)
  deleteNativeChatComposerDraftsForTab('old')
  dropNativeChatPendingAttachmentsForTab('old')
  settleNativeChatPendingAttachment(from, 'paste', '/tmp/retained.png')
  await loading
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts].map(([scope, draft]) => [scope, draft.text, draft.images])).toEqual([
    [to, 'Waiting\n\nEarly addition', [{ id: 'paste', path: '/tmp/retained.png' }]]
  ])
})

it('replays a move on restart until the destination write is durable', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const initial = { text: 'Unsent', images: [], savedAt: 1 }
  storage.drafts.set(from, initial)
  storage.refuseWrites = true
  setNativeChatComposerDraftStorageForTests(storage)
  moveNativeChatPaneDraft(from, to)
  await hydrateNativeChatComposerDrafts()
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts]).toEqual([[from, initial]])
  clearNativeChatComposerDraftsForTests()
  storage.refuseWrites = false
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts.keys()]).toEqual([to])
  expect(storage.drafts.get(to)?.text).toBe('Unsent')
})
