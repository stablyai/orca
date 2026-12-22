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
import { setNativeChatComposerDraftOwnerResolver } from './native-chat-composer-draft-memory'
import { moveNativeChatPaneDraft } from './native-chat-composer-draft-move'
import {
  nativeChatComposerDraftWriteSettled,
  nativeChatComposerDraftWritesSettled
} from './native-chat-composer-draft-persistence'
import { deleteNativeChatComposerDraftsForTab } from './native-chat-composer-draft-removal'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from './native-chat-composer-draft-storage'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'

const from = 'old:11111111-1111-4111-8111-111111111111'
const to = 'new:11111111-1111-4111-8111-111111111111'
const source = { worktreeId: WT, sourceTabId: 'old', leafId: LEAF_A, ptyId: 'live' }
const move = { ...source, targetTabId: 'new' }
const live = { workspaceId: WT, executionHostId: 'local', panePtyId: 'live' } as const

afterEach(() => {
  clearNativeChatComposerDraftsForTests()
  localStorage.clear()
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

it('retries the unfinished half of a clear even when another transfer also edits it', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const draft = { text: 'Sent', images: [], savedAt: 1 }
  storage.drafts.set(from, draft)
  storage.drafts.set(to, { ...draft, text: 'SentMore', savedAt: 2 })
  localStorage.setItem(
    'orca:nativeChatPaneDraftJournal:v1',
    JSON.stringify([
      {
        scopeKey: to,
        at: 2,
        draft: null,
        transfer: {
          id: 'aaaa1111-0000-4000-8000-000000000001',
          from: [from],
          shown: draft,
          cleared: { [from]: 1, [to]: 1 }
        }
      },
      {
        scopeKey: `third:${LEAF_A}`,
        at: 3,
        draft: { ...draft, text: 'More!', savedAt: 3 },
        transfer: {
          id: 'bbbb2222-0000-4000-8000-000000000002',
          from: [to],
          shown: { ...draft, text: 'More', savedAt: 2 }
        }
      }
    ])
  )
  const update = storage.update.bind(storage)
  storage.update = async (...args) => {
    if (args[0] === to) {
      throw new DOMException('refused', 'QuotaExceededError')
    }
    return update(...args)
  }
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts.keys()]).toEqual([to])
  clearNativeChatComposerDraftsForTests()
  storage.update = update
  storage.drafts.set(from, { ...draft, text: 'Sent again', savedAt: 4 })
  setNativeChatComposerDraftStorageForTests(storage)
  const retry = hydrateNativeChatComposerDrafts()
  // A second window finishes just the clear after the read and adds its own suffix.
  const receipt = `aaaa1111-0000-4000-8000-000000000001:${to}`
  await update(to, () => ({ ...draft, text: 'More?', savedAt: 4 }), undefined, [receipt])
  await retry
  await nativeChatComposerDraftWritesSettled()
  expect(
    Object.fromEntries([...storage.drafts].map(([scope, saved]) => [scope, saved.text]))
  ).toEqual({
    [from]: 'Sent again',
    [to]: 'More?!'
  })
})

it('clears only the original text after an interrupted move of a large draft', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const text = 'x'.repeat(260_000)
  storage.drafts.set(from, { text, images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  storage.refuseWrites = true
  moveNativeChatPaneDraft(move)
  updateNativeChatComposerDraft(to, { text: '' }, 'immediate')
  window.dispatchEvent(new Event('pagehide'))
  await nativeChatComposerDraftWritesSettled()
  clearNativeChatComposerDraftsForTests()

  const key = 'orca:nativeChatPaneDraftJournal:v1'
  const [pending]: { run: string }[] = JSON.parse(localStorage.getItem(key)!)
  localStorage.setItem(key, JSON.stringify([{ ...pending, run: 'prior' }]))
  storage.drafts.set(from, { text: `${text}kept`, images: [], savedAt: 2 })
  storage.refuseWrites = false
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.get(from)?.text).toBe('kept')
})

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

it.each([true, false])(
  'only applies input missing from a committed transfer after restart (last save refused = %s)',
  async (refused) => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    const first = 'First'.repeat(45_000)
    storage.drafts.set(from, { text: first, images: [], savedAt: 1 })
    setNativeChatComposerDraftStorageForTests(storage)
    await hydrateNativeChatComposerDrafts()
    updateNativeChatComposerDraft(from, { text: `${first} edit` }, 'deferred')
    storage.drafts.set(from, { text: 'Other', images: [], savedAt: 2 })
    moveNativeChatPaneDraft(move)
    storage.refuseWrites = refused
    updateNativeChatComposerDraft(to, { text: `${first} edit!` }, 'immediate')

    // Capture the journal before the storage callbacks acknowledge the move.
    window.dispatchEvent(new Event('pagehide'))
    const key = 'orca:nativeChatPaneDraftJournal:v1'
    const pending: { run: string }[] = JSON.parse(localStorage.getItem(key)!)
    await nativeChatComposerDraftWritesSettled()
    clearNativeChatComposerDraftsForTests()
    storage.refuseWrites = false
    localStorage.setItem(key, JSON.stringify(pending.map((entry) => ({ ...entry, run: 'prior' }))))
    setNativeChatComposerDraftStorageForTests(storage)
    await hydrateNativeChatComposerDrafts()
    await nativeChatComposerDraftWritesSettled()
    expect([...storage.drafts].map(([scope, draft]) => [scope, draft.text])).toEqual([
      [to, 'Other edit!']
    ])
  }
)
