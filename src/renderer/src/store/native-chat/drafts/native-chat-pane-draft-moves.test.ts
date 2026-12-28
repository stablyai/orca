// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { addConversationReferenceToComposer } from '@/components/native-chat/conversation-reference-insertion'
import { isConversationReferencePending } from './native-chat-pending-conversation-references'
import type { ConversationReference } from '#shared/conversation-reference'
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
  reorderNativeChatImages,
  settleNativeChatPendingAttachment
} from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { setNativeChatComposerDraftOwnerResolver } from './native-chat-composer-draft-memory'
import { moveNativeChatPaneDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-move'
import {
  nativeChatComposerDraftWriteSettled,
  nativeChatComposerDraftWritesSettled
} from './native-chat-composer-draft-persistence'
import { deleteNativeChatComposerDraftsForTab } from '@/store/native-chat/drafts/native-chat-composer-draft-removal'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from './native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'

const from = 'old:11111111-1111-4111-8111-111111111111'
const to = 'new:11111111-1111-4111-8111-111111111111'
const source = { worktreeId: WT, sourceTabId: 'old', leafId: LEAF_A, ptyId: 'live' }
const move = { ...source, targetTabId: 'new' }
const live = { workspaceId: WT, executionHostId: 'local', panePtyId: 'live' } as const

afterEach(() => {
  vi.unstubAllGlobals()
  clearNativeChatComposerDraftsForTests()
  localStorage.clear()
})

it('keeps a late conversation reference only on the moved pane across a restart', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  const reply = Promise.withResolvers<ConversationReference>()
  vi.stubGlobal('api', { aiVault: { createConversationReference: () => reply.promise } })
  updateNativeChatComposerDraft(from, { text: 'Original  ' }, 'immediate')
  const result = addConversationReferenceToComposer(
    {
      scope: () => from,
      input: { current: null },
      element: () => null,
      disabled: () => false,
      composing: () => false,
      environmentId: () => undefined
    },
    { title: 'Review', source: { kind: 'transcript', agent: 'claude', sessionId: 'source' } }
  )
  setNativeChatComposerDraftOwnerResolver((key) => (key === to ? live : undefined))
  moveNativeChatPaneDraft(move)
  const held = [isConversationReferencePending(from), isConversationReferencePending(to)]
  updateNativeChatComposerDraft(from, { text: 'Another chat' }, 'immediate')
  const uri = 'orca-conversation://reference/12345678-1234-4234-8234-123456789abc?host=local'
  reply.resolve({ uri, title: 'Review', agent: 'claude' })
  await result
  await nativeChatComposerDraftWritesSettled()
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  expect(readNativeChatComposerDraft(from).text).toBe('Another chat')
  expect(readNativeChatComposerDraft(to).text).toBe(`Original  [Review](${uri}) `)
  expect(held).toEqual([false, true])
  expect(isConversationReferencePending(to)).toBe(false)
})

it('keeps an unread draft and a pending paste when its former tab closes', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(from, { text: 'Waiting', images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)
  setNativeChatComposerDraftOwnerResolver((key) => (key === to ? live : undefined))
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

it('keeps image numbers when reordered pastes finish out of order after the pane moves', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(storage)
  setNativeChatComposerDraftOwnerResolver((key) => (key === to ? live : undefined))
  await hydrateNativeChatComposerDrafts()
  for (const id of ['a', 'b', 'c', 'd']) {
    addNativeChatPendingAttachment(from, { id, path: '', pending: true })
  }
  settleNativeChatPendingAttachment(from, 'a', '/images/a.png')
  settleNativeChatPendingAttachment(from, 'd', '/images/d.png')
  reorderNativeChatImages(from, ['c', 'd', 'b', 'a'])
  moveNativeChatPaneDraft(move)
  settleNativeChatPendingAttachment(from, 'b', '/images/b.png')
  settleNativeChatPendingAttachment(from, 'c', '/images/c.png')
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.get(to)?.images).toEqual([
    { id: 'c', path: '/images/c.png' },
    { id: 'd', path: '/images/d.png' },
    { id: 'b', path: '/images/b.png' },
    { id: 'a', path: '/images/a.png' }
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
    setNativeChatComposerDraftOwnerResolver((key) => (key === to ? live : undefined))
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

it('never retires a newer save when the pane returns before its first transfer runs', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(from, { text: 'First', images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  const release = Promise.withResolvers<void>()
  const update = storage.update.bind(storage)
  storage.update = async (...args) => {
    storage.update = update
    await release.promise
    return update(...args)
  }
  moveNativeChatPaneDraft(move)
  moveNativeChatPaneDraft({ ...move, sourceTabId: 'new', targetTabId: 'old' })
  updateNativeChatComposerDraft(from, { text: 'Updated' }, 'immediate')
  await nativeChatComposerDraftWriteSettled(from)
  release.resolve()
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts].map(([scope, draft]) => [scope, draft.text])).toEqual([
    [from, 'Updated']
  ])
})

it('keeps a queued addition and revisions another window saved on both sides of the move', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(from, { text: 'First', images: [], savedAt: 1 })
  storage.drafts.set(to, { text: 'Previously here', images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  storage.drafts.set(from, { text: 'Edited elsewhere', images: [], savedAt: 2 })
  storage.drafts.set(to, { text: 'Destination', images: [], savedAt: 3 })
  moveNativeChatPaneDraft(move)
  appendToNativeChatComposerDraft(to, { text: 'Local' })
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts].map(([scope, draft]) => [scope, draft.text])).toEqual([
    [to, 'Destination\n\nEdited elsewhere\n\nLocal']
  ])
  expect(readNativeChatComposerDraft(to).text).toBe('Destination\n\nEdited elsewhere\n\nLocal')
})

it.each(['before', 'during'])(
  'preserves an independent save %s recovery of a pending move',
  async (when) => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    const initial = { text: 'First', images: [], savedAt: 1 }
    storage.drafts.set(to, initial)
    setNativeChatComposerDraftStorageForTests(storage)
    localStorage.setItem(
      'orca:nativeChatPaneDraftJournal:v1',
      JSON.stringify([
        {
          scopeKey: to,
          at: 2,
          draft: { ...initial, text: 'First\n\nLocal', savedAt: 2 },
          transfer: { id: 'aaaa1111-0000-4000-8000-000000000001', from: [from], shown: initial }
        }
      ])
    )
    const loading = when === 'during' ? hydrateNativeChatComposerDrafts() : undefined
    storage.drafts.set(to, { ...initial, text: 'Other window', savedAt: 3 })
    await (loading ?? hydrateNativeChatComposerDrafts())
    await nativeChatComposerDraftWritesSettled()
    expect(storage.drafts.get(to)?.text).toBe('Other window\n\nLocal')
    expect(localStorage.getItem('orca:nativeChatPaneDraftJournal:v1')).toBeNull()
  }
)

it('retains edits made between moves when the first transfer could not be saved', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(from, { text: 'First', images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  storage.refuseWrites = true
  moveNativeChatPaneDraft(move)
  appendToNativeChatComposerDraft(to, { text: 'Local' })
  await nativeChatComposerDraftWritesSettled()
  storage.drafts.set(from, { text: 'Edited elsewhere', images: [], savedAt: 2 })
  storage.refuseWrites = false
  moveNativeChatPaneDraft({ ...move, sourceTabId: 'new', targetTabId: 'third' })
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts].map(([scope, draft]) => [scope, draft.text])).toEqual([
    ['third:11111111-1111-4111-8111-111111111111', 'Edited elsewhere\n\nLocal']
  ])
})

it('does not revive a saved draft already moved and cleared by another window', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(from, { text: 'Sent', images: [], savedAt: 1 })
  storage.drafts.set(to, { text: 'Cleared', images: [], savedAt: 2 })
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  storage.drafts.clear()
  moveNativeChatPaneDraft(move)
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts]).toEqual([])
  expect(readNativeChatComposerDraft(to).text).toBe('')
})
