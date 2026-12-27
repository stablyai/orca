// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import {
  captureNativeChatComposerSubmission,
  setNativeChatComposerDraftOwnerResolver
} from './native-chat-composer-draft-memory'
import { moveNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-move'
import * as persistence from './native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage as memory,
  setNativeChatComposerDraftStorageForTests,
  type NativeChatComposerDraftOwner as Owner
} from './native-chat-composer-draft-storage'
import {
  appendToNativeChatComposerDraft,
  finishNativeChatComposerSubmission,
  readNativeChatComposerDraft as read,
  updateNativeChatComposerDraft as edit
} from './native-chat-composer-draft-store'
import { MAX_JOURNAL_ADDITIONS_CHARS } from './native-chat-composer-draft-journal'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { recoverLoadedLaunchDrafts } from './native-chat-launch-draft-recovery'

const settled = persistence.nativeChatComposerDraftWritesSettled
const from = 'pending-worktree-creation:11111111-1111-4111-8111-111111111111'
const to = 'agent-session:launched'
const owner: Owner = { workspaceId: 'repo::/work', executionHostId: 'ssh:box' }
const transferId = 'launch-move-11111111-1111-4111-8111-111111111111:agent-session:launched'
const launchMoveTarget = { destinationScope: to, owner, transferId }
const journal = 'orca:nativeChatComposerDraftJournal:v1'
const priorRun = () => localStorage.getItem(journal)!.replace(/"run":"[^"]+"/g, '"run":"older"')
const image = { id: 'shot', path: '/images/diagram.png' }
const selection = { agent: 'codex', options: { model: 'small' } } as const
const launch = { text: 'Launch', images: [image], targetSelection: selection }
const source = { ...launch, text: 'Note 1: move the arrow', savedAt: 1, launchMoveTarget }
type Storage = ReturnType<typeof memory>

async function start(storage: Storage, live: Owner | null = owner): Promise<void> {
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(storage)
  setNativeChatComposerDraftOwnerResolver((key) => (key === to && live ? live : undefined))
  await hydrateNativeChatComposerDrafts()
  await settled()
}

afterEach(() => {
  clearNativeChatComposerDraftsForTests()
  localStorage.clear()
})

it.each([true, false])(
  'distinguishes a repeated follow-up from its uncleared original on reload (typed again = %s)',
  async (typedAgain) => {
    const disk = memory()
    const first = { id: 'first', path: '/images/first.png' }
    const second = { id: 'second', path: '/images/second.png' }
    const original = { text: 'Try again', images: [first], savedAt: 1, owner }
    disk.drafts.set(to, original)
    await start(disk)
    edit(to, { images: [first, second] }, 'immediate')
    const waiting = captureNativeChatComposerSubmission(to)
    edit(to, { text: '', images: [] }, 'immediate')
    if (typedAgain) {
      edit(to, { text: 'Try again' }, 'deferred')
      window.dispatchEvent(new Event('pagehide'))
    }
    appendToNativeChatComposerDraft(to, { images: [image] })
    const imageOnly = priorRun()
    finishNativeChatComposerSubmission(to, waiting, true)
    const checkpoint = priorRun()
    await settled()
    // Storage committed only the first photo before the window closed.
    disk.drafts.set(to, original)
    // A second window can persist the image before the first window returns its pending send.
    localStorage.setItem(journal, imageOnly)
    await start(disk)
    for (let replay = 0; replay < 2; replay++) {
      localStorage.setItem(journal, checkpoint)
      await start(disk)
      const draft = read(to)
      expect(draft.text).toBe(typedAgain ? 'Try again\n\nTry again' : 'Try again')
      expect(draft.images.map(({ id }) => id).sort()).toEqual(['first', 'second', 'shot'])
    }
  }
)

it('recovers a source checkpoint only when its exact host and chat return', async () => {
  const disk = memory()
  disk.drafts.set(from, source)
  for (const live of [
    null,
    { ...owner, executionHostId: 'local' as const },
    { ...owner, workspaceId: 'other::/work' }
  ]) {
    await start(disk, live)
    expect([...disk.drafts.keys()]).toEqual([from])
  }
  setNativeChatComposerDraftOwnerResolver((key) => (key === to ? owner : undefined))
  await recoverLoadedLaunchDrafts()
  expect([...disk.drafts.keys()]).toEqual([to])
  expect(disk.drafts.get(to)).toMatchObject({ ...launch, text: 'Note 1: move the arrow', owner })
})

it('keeps the source through a refused move without restoring a message sent before retry', async () => {
  const storage = memory()
  storage.drafts.set(from, source)
  await start(storage, null)
  storage.refuseWrites = true
  moveNativeChatComposerDraft(from, to, owner)
  await settled()
  expect([...storage.drafts.keys()]).toEqual([from])
  edit(to, { text: '', images: [], targetSelection: undefined }, 'immediate')
  await settled()
  storage.refuseWrites = false
  localStorage.setItem(journal, priorRun())
  await start(storage, null)
  await start(storage)
  expect(storage.drafts.size).toBe(0)
  expect(read(to)).toMatchObject({ text: '', images: [] })
})

it('holds writes made after the transaction read until the merged draft is durable', async () => {
  const storage = memory()
  storage.drafts.set(from, source)
  const update = storage.update
  storage.update = async (...args) => {
    await update(...args)
    edit(to, { text: 'Typed' }, 'immediate')
    window.dispatchEvent(new Event('pagehide'))
    storage.refuseWrites = true
  }
  await start(storage)
  expect(storage.drafts.get(to)?.text).toBe('Note 1: move the arrow')
  expect(read(to).text).toBe('Typed\n\nNote 1: move the arrow')
  storage.refuseWrites = false
  localStorage.setItem(journal, priorRun())
  await start(storage)
  expect(storage.drafts.get(to)?.text).toBe('Typed\n\nNote 1: move the arrow')
})

it('does not let earlier priorCopies hints crowd out a returned draft near the journal cap', async () => {
  const storage = memory()
  const other = 'agent-session:other'
  const first = { id: 'first', path: '/images/first.png' }
  const second = { id: 'second', path: '/images/second.png' }
  const partialDisk = { text: 'Earlier 0', images: [first], savedAt: 1, owner }

  // Measure the exact serialized size of the target returned-draft entry.
  await start(storage)
  storage.refuseWrites = true
  edit(other, { text: 'Keep this draft', images: [] }, 'immediate')
  const probe = captureNativeChatComposerSubmission(other)
  edit(other, { text: '', images: [] }, 'immediate')
  finishNativeChatComposerSubmission(other, probe, true)
  const targetEntryBytes = localStorage.getItem(journal)!.length - 1
  await settled()

  // Seed four earlier refused sends with images so each carries a priorCopies hint.
  localStorage.clear()
  storage.refuseWrites = false
  storage.drafts.set('agent-session:earlier-0', partialDisk)
  await start(storage)
  storage.refuseWrites = true

  edit(
    'agent-session:earlier-0',
    { text: 'Earlier 0 updated', images: [first, second] },
    'immediate'
  )
  const firstPending = captureNativeChatComposerSubmission('agent-session:earlier-0')
  edit('agent-session:earlier-0', { text: '', images: [] }, 'immediate')
  finishNativeChatComposerSubmission('agent-session:earlier-0', firstPending, true)
  for (let i = 1; i < 4; i++) {
    const scope = `agent-session:earlier-${i}`
    edit(scope, { text: `Earlier ${i}`, images: [image] }, 'immediate')
    const pending = captureNativeChatComposerSubmission(scope)
    edit(scope, { text: '', images: [] }, 'immediate')
    finishNativeChatComposerSubmission(scope, pending, true)
  }

  // Normalize prior entries and measure pad-entry overhead, then pad right below the cap without hints.
  appendToNativeChatComposerDraft('agent-session:pad-1', { text: 'p', images: [] })
  const beforePad2 = localStorage.getItem(journal)!.length
  appendToNativeChatComposerDraft('agent-session:pad-2', { text: 'p', images: [] })
  const afterPad2 = localStorage.getItem(journal)!.length
  const padEntryOverhead = afterPad2 - beforePad2 - 1
  const padLength =
    MAX_JOURNAL_ADDITIONS_CHARS - afterPad2 - padEntryOverhead - targetEntryBytes + 32
  expect(
    appendToNativeChatComposerDraft('agent-session:pad-3', {
      text: 'p'.repeat(padLength),
      images: []
    })
  ).toBe(true)

  edit(other, { text: 'Keep this draft', images: [] }, 'immediate')
  const waiting = captureNativeChatComposerSubmission(other)
  edit(other, { text: '', images: [] }, 'immediate')
  finishNativeChatComposerSubmission(other, waiting, true)

  const raw = localStorage.getItem(journal)!
  const saved: { scopeKey: string; priorCopies?: number }[] = JSON.parse(raw)
  expect(raw.length).toBeGreaterThan(MAX_JOURNAL_ADDITIONS_CHARS)
  expect(saved.filter((entry) => entry.priorCopies !== undefined)).toHaveLength(4)
  // Payloads that exceed the cap even without hints are still refused.
  expect(appendToNativeChatComposerDraft('agent-session:too-big', { text: 'z'.repeat(200) })).toBe(
    false
  )

  const checkpoint = priorRun()
  await settled()
  storage.refuseWrites = false
  storage.drafts.set('agent-session:earlier-0', partialDisk)
  localStorage.setItem(journal, checkpoint)
  await start(storage)
  expect(read(other).text).toBe('Keep this draft')
  expect(read('agent-session:earlier-0')).toMatchObject({
    text: 'Earlier 0\n\nEarlier 0 updated',
    images: [first, second]
  })
})
