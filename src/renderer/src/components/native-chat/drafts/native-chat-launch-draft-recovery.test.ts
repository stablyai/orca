// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { setNativeChatComposerDraftOwnerResolver } from './native-chat-composer-draft-memory'
import { moveNativeChatComposerDraft } from './native-chat-composer-draft-move'
import * as persistence from './native-chat-composer-draft-persistence'
import {
  createMemoryNativeChatComposerDraftStorage as memory,
  setNativeChatComposerDraftStorageForTests,
  type NativeChatComposerDraftOwner as Owner
} from './native-chat-composer-draft-storage'
import {
  readNativeChatComposerDraft as read,
  updateNativeChatComposerDraft as edit
} from './native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'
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
const source = {
  text: 'Note 1: move the arrow',
  images: [image],
  targetSelection: selection,
  savedAt: 1,
  launchMoveTarget
}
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

it('recovers from the source checkpoint alone before the first destination write', async () => {
  const storage = memory()
  await start(storage)
  const disk = memory()
  const write = storage.write
  storage.write = (...args) => {
    if (args[0] === to) {
      disk.drafts.set(from, storage.drafts.get(from)!)
    }
    return write(...args)
  }
  edit(from, launch, 'immediate')
  moveNativeChatComposerDraft(from, to, owner)
  await settled()
  localStorage.clear()
  await start(disk)
  expect([...disk.drafts.keys()]).toEqual([to])
  expect(disk.drafts.get(to)).toMatchObject({ ...launch, owner })
})

it('keeps the source through a refused move and replays its journal exactly once', async () => {
  const storage = memory()
  await start(storage)
  edit(from, launch, 'immediate')
  await settled()
  storage.refuseWrites = true
  moveNativeChatComposerDraft(from, to, owner)
  await settled()
  expect([...storage.drafts.keys()]).toEqual([from])
  const replay = priorRun()
  storage.refuseWrites = false
  localStorage.setItem(journal, replay)
  await start(storage)
  expect([...storage.drafts.keys()]).toEqual([to])
  expect(storage.drafts.get(to)).toMatchObject({ ...launch, owner })
  edit(to, { text: 'Replacement', targetSelection: undefined, images: [] }, 'immediate')
  await settled()
  localStorage.setItem(journal, replay)
  await start(storage)
  expect(read(to)).toMatchObject({ text: 'Replacement', images: [] })
  expect(read(to).targetSelection).toBeUndefined()
})

it('does not restore a sent draft after storage refused the move and the clear', async () => {
  const storage = memory()
  storage.drafts.set(from, source)
  await start(storage, null)
  storage.refuseWrites = true
  moveNativeChatComposerDraft(from, to, owner)
  await settled()
  edit(to, { text: '', images: [], targetSelection: undefined }, 'immediate')
  await settled()
  storage.refuseWrites = false
  localStorage.setItem(journal, priorRun())
  await start(storage)
  expect(storage.drafts.size).toBe(0)
  expect(read(to)).toMatchObject({ text: '', images: [] })
})

it('waits for the exact chat and host before consuming a saved move', async () => {
  const storage = memory()
  storage.drafts.set(from, source)
  await start(storage, null)
  expect([...storage.drafts.keys()]).toEqual([from])
  await start(storage, { ...owner, executionHostId: 'local' })
  expect([...storage.drafts.keys()]).toEqual([from])
  await start(storage, { ...owner, workspaceId: 'other::/work' })
  expect([...storage.drafts.keys()]).toEqual([from])
  setNativeChatComposerDraftOwnerResolver((key) => (key === to ? owner : undefined))
  await recoverLoadedLaunchDrafts()
  expect([...storage.drafts.keys()]).toEqual([to])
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
