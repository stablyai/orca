// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { moveNativeChatPaneDraft } from './native-chat-composer-draft-move'
import { nativeChatComposerDraftWritesSettled } from './native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from './native-chat-composer-draft-storage'
import { onPaneDraftsLoaded } from './native-chat-pane-draft-moves'
import { updateNativeChatComposerDraft } from './native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'

const from = 'old:11111111-1111-4111-8111-111111111111'
const to = 'new:11111111-1111-4111-8111-111111111111'
const move = {
  worktreeId: 'workspace',
  sourceTabId: 'old',
  targetTabId: 'new',
  leafId: '11111111-1111-4111-8111-111111111111',
  ptyId: 'live'
}

afterEach(() => {
  clearNativeChatComposerDraftsForTests()
  localStorage.clear()
})

async function restart(
  storage: ReturnType<typeof createMemoryNativeChatComposerDraftStorage>,
  onLoaded?: () => void
) {
  // Capture the journal before storage callbacks acknowledge the move.
  window.dispatchEvent(new Event('pagehide'))
  const key = 'orca:nativeChatPaneDraftJournal:v1'
  const pending: { run: string }[] = JSON.parse(localStorage.getItem(key) ?? '[]')
  await nativeChatComposerDraftWritesSettled()
  clearNativeChatComposerDraftsForTests()
  storage.refuseWrites = false
  if (onLoaded) {
    onPaneDraftsLoaded(onLoaded)
  }
  localStorage.setItem(key, JSON.stringify(pending.map((entry) => ({ ...entry, run: 'prior' }))))
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  await nativeChatComposerDraftWritesSettled()
}

it.each([true, false])(
  'restores a first save interrupted at pickup unless it committed and was cleared (committed = %s)',
  async (committed) => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    setNativeChatComposerDraftStorageForTests(storage)
    await hydrateNativeChatComposerDrafts()
    storage.refuseWrites = !committed
    updateNativeChatComposerDraft(from, { text: 'Unsent' }, 'immediate')
    if (committed) {
      storage.drafts.delete(from)
    }
    storage.refuseWrites = true
    moveNativeChatPaneDraft(move)
    await restart(storage)
    expect([...storage.drafts.values()].map((draft) => draft.text)).toEqual(
      committed ? [] : ['Unsent']
    )
  }
)

it('keeps a pending attachment when only the later text replacement committed during recovery', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const original = { text: 'Before', images: [], savedAt: 1 }
  const image = { id: 'image', path: 'image.png' }
  const replacement = { text: 'After', images: [], savedAt: 3 }
  const second = '22222222-2222-4222-8222-222222222222'
  storage.drafts.set(from, original)
  setNativeChatComposerDraftStorageForTests(storage)
  localStorage.setItem(
    'orca:nativeChatPaneDraftJournal:v1',
    JSON.stringify([
      {
        scopeKey: to,
        at: 2,
        draft: { ...original, images: [image], savedAt: 2 },
        transfer: { id: '33333333-3333-4333-8333-333333333333', from: [from], shown: original }
      },
      {
        scopeKey: `third:${move.leafId}`,
        at: 3,
        draft: replacement,
        transfer: { id: second, from: [from], shown: original }
      }
    ])
  )
  const loading = hydrateNativeChatComposerDrafts()
  await storage.update(from, () => replacement, undefined, [`${second}:${from}`])
  await loading
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.get(from)).toMatchObject({ text: 'After', images: [image] })
})

it('replaces an oversized revision without losing a concurrent edit after a restart', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(from, { text: 'First', images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  storage.drafts.set(from, { text: 'Other', images: [], savedAt: 2 })
  moveNativeChatPaneDraft(move)
  updateNativeChatComposerDraft(to, { text: 'Y'.repeat(260_000) }, 'immediate')
  storage.refuseWrites = true
  updateNativeChatComposerDraft(to, { text: 'Done' }, 'immediate')
  await restart(storage)
  expect(storage.drafts.get(to)?.text).toBe('Other\n\nDone')
})

it('recovers a replacement across both addresses when the layout arrives before draft writes', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(from, { text: 'Source', images: [], savedAt: 1 })
  storage.drafts.set(to, { text: 'Destination', images: [], savedAt: 2 })
  storage.refuseWrites = true
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  moveNativeChatPaneDraft(move)
  updateNativeChatComposerDraft(to, { text: 'Replacement' }, 'immediate')
  await restart(storage, () => moveNativeChatPaneDraft(move))
  expect([...storage.drafts].map(([scope, draft]) => [scope, draft.text])).toEqual([
    [to, 'Replacement']
  ])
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
  storage.drafts.set(from, { text: `${text}kept`, images: [], savedAt: 2 })
  await restart(storage)
  expect(storage.drafts.get(from)?.text).toBe('kept')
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
    if (refused) {
      for (const letter of 'abcdxyz') {
        updateNativeChatComposerDraft(to, { text: letter.repeat(230_000) }, 'immediate')
      }
    }
    updateNativeChatComposerDraft(to, { text: `${first} edit!` }, 'immediate')

    await restart(storage)
    expect([...storage.drafts].map(([scope, draft]) => [scope, draft.text])).toEqual([
      [to, 'Other edit!']
    ])
  }
)
