// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { recoverFramePaneDrafts } from '@/runtime/workspace-layout/frames/frame-moved-terminal-panes'
import {
  makeLayout,
  LEAF_A,
  pane,
  WT
} from '@/runtime/workspace-layout/frames/local-pty-retirement.test-fixture'
import {
  addNativeChatPendingAttachment,
  dropNativeChatPendingAttachmentsForTab,
  settleNativeChatPendingAttachment
} from '../attachments/chips/native-chat-pending-attachment-cache'
import { replayNativeChatComposerDraftJournal } from './native-chat-composer-draft-journal'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { moveNativeChatPaneDraft } from './native-chat-composer-draft-move'
import { nativeChatComposerDraftWritesSettled } from './native-chat-composer-draft-persistence'
import { deleteNativeChatComposerDraftsForTab } from './native-chat-composer-draft-removal'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from './native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'

const from = 'old:11111111-1111-4111-8111-111111111111'
const to = 'new:11111111-1111-4111-8111-111111111111'
const move = {
  worktreeId: WT,
  sourceTabId: 'old',
  targetTabId: 'new',
  leafId: LEAF_A,
  ptyId: 'live'
}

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
  moveNativeChatPaneDraft(move)
  deleteNativeChatComposerDraftsForTab('old')
  dropNativeChatPendingAttachmentsForTab('old')
  settleNativeChatPendingAttachment(from, 'paste', '/tmp/retained.png')
  await loading
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts].map(([scope, draft]) => [scope, draft.text, draft.images])).toEqual([
    [to, 'Waiting\n\nEarly addition', [{ id: 'paste', path: '/tmp/retained.png' }]]
  ])
})

it.each([
  ['new', 'live', to],
  ['old', 'live', from],
  ['new', 'replacement', from]
])(
  'recovers a refused write only at the current owner after restart (%s, %s)',
  async (tabId, ptyId, expected) => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    const initial = { text: 'Unsent', images: [], savedAt: 1 }
    storage.drafts.set(from, initial)
    storage.refuseWrites = true
    setNativeChatComposerDraftStorageForTests(storage)
    moveNativeChatPaneDraft(move)
    await hydrateNativeChatComposerDrafts()
    await nativeChatComposerDraftWritesSettled()
    expect([...storage.drafts]).toEqual([[from, initial]])
    clearNativeChatComposerDraftsForTests()
    storage.refuseWrites = false
    setNativeChatComposerDraftStorageForTests(storage)
    await hydrateNativeChatComposerDrafts()
    const layout = makeLayout(WT, [pane(ptyId, 1)])
    layout.tabs[0] = { ...layout.tabs[0]!, id: tabId, entityId: tabId }
    layout.groups[0]!.tabIds = [tabId]
    recoverFramePaneDrafts({ [WT]: layout }, [WT])
    await nativeChatComposerDraftWritesSettled()
    expect([...storage.drafts.keys()]).toEqual([expected])
    expect(storage.drafts.get(expected)?.text).toBe('Unsent')
  }
)

it('rebases a queued addition on the revision recovered from another window', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(from, { text: 'First', images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  storage.drafts.set(from, { text: 'Edited elsewhere', images: [], savedAt: 2 })
  moveNativeChatPaneDraft(move)
  appendToNativeChatComposerDraft(to, { text: 'Local' })
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts].map(([scope, draft]) => [scope, draft.text])).toEqual([
    [to, 'Edited elsewhere\n\nLocal']
  ])
  expect(readNativeChatComposerDraft(to).text).toBe('Edited elsewhere\n\nLocal')
})

it('does not revive a saved draft already moved and cleared by another window', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(from, { text: 'Sent', images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  storage.drafts.delete(from)
  moveNativeChatPaneDraft(move)
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts]).toEqual([])
  expect(readNativeChatComposerDraft(to).text).toBe('')
})

it('does not replay a cleared addition after an earlier move retires the same source', () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  replayNativeChatComposerDraftJournal(storage.drafts, [
    { scopeKey: from, at: 2, addition: { text: 'Cleared' } },
    { scopeKey: from, at: 3, draft: null },
    { scopeKey: from, at: 1, draft: null },
    { scopeKey: from, at: 4, addition: { text: 'Retained' } }
  ])
  expect(storage.drafts.get(from)?.text).toBe('Retained')
})
