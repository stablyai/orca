// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import * as launches from '@/lib/agent-session/launch/structured-agent-session-launch-persistence'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import {
  restoredImageChecks,
  setNativeChatComposerDraftOwnerResolver
} from './native-chat-composer-draft-memory'
import { moveNativeChatComposerDraft } from './native-chat-composer-draft-move'
import * as persistence from './native-chat-composer-draft-persistence'
import { deleteNativeChatComposerDraftsOwnedBy } from './native-chat-composer-draft-removal'
import {
  createMemoryNativeChatComposerDraftStorage as memory,
  setNativeChatComposerDraftStorageForTests,
  type NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'
import {
  readNativeChatComposerDraft as read,
  updateNativeChatComposerDraft as edit
} from './native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'
import {
  preparePendingLaunchDraftMove,
  recoverLoadedLaunchDrafts
} from './native-chat-launch-draft-recovery'
import { previousPaneDrafts } from './native-chat-pane-draft-moves'

const settled = persistence.nativeChatComposerDraftWritesSettled
const from = 'pending-worktree-creation:11111111-1111-4111-8111-111111111111'
const to = 'agent-session:launched'
const owner: NativeChatComposerDraftOwner = {
  workspaceId: 'repo::/work',
  executionHostId: 'ssh:box'
}
const transferId = 'launch-move-11111111-1111-4111-8111-111111111111:agent-session:launched'
const launchMoveTarget = { destinationScope: to, owner, transferId }
const journal = 'orca:nativeChatComposerDraftJournal:v1'
const image = { id: 'shot', path: '/images/diagram.png' }
const selection = { agent: 'codex', options: { model: 'small' } } as const
const source = {
  text: 'Note 1: move the arrow',
  images: [image],
  targetSelection: selection,
  savedAt: 1,
  launchMoveTarget
}
type Storage = ReturnType<typeof memory>

async function start(
  storage: Storage,
  live: NativeChatComposerDraftOwner | null = owner
): Promise<void> {
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(storage)
  setNativeChatComposerDraftOwnerResolver((key) => (key === to && live ? live : undefined))
  await hydrateNativeChatComposerDrafts()
  await settled()
}

afterEach(() => {
  vi.unstubAllGlobals()
  launches.retireStructuredAgentLaunchCancellationTombstonePersisted('launched')
  clearNativeChatComposerDraftsForTests()
  localStorage.clear()
})

it('checkpoints the destination before its first write even when localStorage is full', async () => {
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
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    removeItem: () => {},
    setItem: () => {
      throw new DOMException('full', 'QuotaExceededError')
    }
  })
  edit(from, { text: 'Launch', images: [image], targetSelection: selection }, 'immediate')
  moveNativeChatComposerDraft(from, to, owner)
  await settled()
  vi.unstubAllGlobals()
  expect(disk.drafts.get(from)?.launchMoveTarget).toEqual(launchMoveTarget)
  await start(disk)
  expect([...disk.drafts.keys()]).toEqual([to])
  expect(disk.drafts.get(to)).toMatchObject({
    text: 'Launch',
    images: [image],
    targetSelection: selection,
    owner
  })
  expect(restoredImageChecks.get(to)?.[0]?.image.id).toBe('shot')
})

it('keeps the source through a refused move and replays its journal exactly once', async () => {
  const storage = memory()
  await start(storage)
  const draft = {
    text: '/review [Pasted text](orca-paste:22222222-2222-4222-8222-222222222222)',
    pastedTextFiles: { '22222222-2222-4222-8222-222222222222': '/paste/details.txt' },
    skillOrigin: '/review',
    document: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'nativeChatSkill', attrs: { token: '/review' } },
            {
              type: 'text',
              text: ' [Pasted text](orca-paste:22222222-2222-4222-8222-222222222222)'
            }
          ]
        }
      ]
    },
    images: [image],
    targetSelection: selection
  }
  edit(from, draft, 'immediate')
  await settled()
  storage.refuseWrites = true
  moveNativeChatComposerDraft(from, to, owner)
  await settled()
  expect([...storage.drafts.keys()]).toEqual([from])
  const replay = localStorage.getItem(journal)!.replace(/"run":"[^"]+"/g, '"run":"older"')
  expect(replay).toContain(transferId)
  storage.refuseWrites = false
  localStorage.setItem(journal, replay)
  await start(storage)
  expect([...storage.drafts.keys()]).toEqual([to])
  expect(storage.drafts.get(to)).toMatchObject({ ...draft, owner })
  edit(
    to,
    { text: 'Sent and edited', document: undefined, targetSelection: undefined, images: [] },
    'immediate'
  )
  await settled()
  localStorage.setItem(journal, replay)
  await start(storage)
  expect(read(to)).toMatchObject({ text: 'Sent and edited', images: [] })
  expect(read(to).targetSelection).toBeUndefined()
})

it('preserves the picked agent when the destination happens to end in the same plain text', async () => {
  const storage = memory()
  storage.drafts.set(from, { ...source, text: 'Review', images: [] })
  storage.drafts.set(to, { text: 'Existing review: Review', images: [], savedAt: 2 })
  await start(storage)
  expect(read(to)).toMatchObject({
    text: 'Existing review: Review\n\nReview',
    targetSelection: selection
  })
})

it('does not infer a transfer from matching text suffixes or shared image IDs', async () => {
  const storage = memory()
  storage.drafts.set(from, source)
  storage.drafts.set(to, {
    text: 'Existing\n\nNote 1: move the arrow',
    images: [image],
    savedAt: 2
  })
  await start(storage)
  expect(storage.drafts.get(to)).toMatchObject({
    text: 'Existing\n\nNote 1: move the arrow\n\nNote 1: move the arrow',
    images: [image],
    targetSelection: selection
  })
  expect(storage.drafts.has(from)).toBe(false)
})

it('retains the source for retry when the recovery transaction is refused', async () => {
  const storage = memory()
  storage.drafts.set(from, source)
  storage.refuseWrites = true
  await start(storage)
  expect([...storage.drafts.keys()]).toEqual([from])
  expect(read(to).text).toBe('')
  storage.refuseWrites = false
  await recoverLoadedLaunchDrafts()
  expect([...storage.drafts.keys()]).toEqual([to])
  expect(read(to).text).toBe('Note 1: move the arrow')
})

it('keeps new notes on a shared image and respects the agent already picked in the chat', async () => {
  const storage = memory()
  storage.drafts.set(from, source)
  storage.drafts.set(to, {
    text: 'Earlier note',
    images: [image],
    savedAt: 2,
    targetSelection: { agent: 'claude' }
  })
  await start(storage)
  expect(read(to)).toMatchObject({
    text: 'Earlier note\n\nNote 1: move the arrow',
    images: [image],
    targetSelection: { agent: 'claude' }
  })
})

it('recognizes a committed live move even if the chat was edited before source removal', async () => {
  const storage = memory()
  storage.drafts.set(from, source)
  await start(storage, null)
  storage.refuseWrites = true
  moveNativeChatComposerDraft(from, to, owner)
  storage.refuseWrites = false
  edit(to, { text: 'New work', targetSelection: undefined }, 'immediate')
  await settled()
  expect(read(to)).not.toHaveProperty('launchReceipt')
  storage.drafts.set(from, source)
  await start(storage)
  expect([...storage.drafts.keys()]).toEqual([to])
  expect(read(to).text).toBe('New work')
  expect(read(to).targetSelection).toBeUndefined()
})

it('leaves unaddressed UUID drafts alone even when an unrelated chat exists', async () => {
  const storage = memory()
  storage.drafts.set(from, { text: 'Private', images: [], savedAt: 1 })
  await start(storage)
  expect(previousPaneDrafts.has(from)).toBe(false)
  expect([...storage.drafts.keys()]).toEqual([from])
  expect(read(to).text).toBe('')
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

it('does not consume live input after a clear and retype or while another window holds its lock', async () => {
  const storage = memory()
  await start(storage)
  edit(from, { text: 'First' }, 'immediate')
  preparePendingLaunchDraftMove(from, to, owner)
  edit(from, { text: '' }, 'immediate')
  await settled()
  edit(from, { text: 'Replacement' }, 'immediate')
  await settled()
  await recoverLoadedLaunchDrafts()
  expect(storage.drafts.get(from)).toMatchObject({ text: 'Replacement', launchMoveTarget })
  vi.stubGlobal('navigator', {
    locks: {
      request: async (_key: string, _options: LockOptions, run: LockGrantedCallback<void>) =>
        run(null)
    }
  })
  await start(storage)
  expect([...storage.drafts.keys()]).toEqual([from])
  vi.unstubAllGlobals()
  deleteNativeChatComposerDraftsOwnedBy(owner)
  await settled()
  expect(storage.drafts.size).toBe(0)
})

it('leaves the source intact if cancellation lands while waiting for the Web Lock', async () => {
  const storage = memory()
  storage.drafts.set(from, source)
  vi.stubGlobal('navigator', {
    locks: {
      request: async (key: string, _options: LockOptions, run: LockGrantedCallback<void>) => {
        launches.markStructuredAgentLaunchCancelledPersisted('launched', 'ssh:box')
        return run({ name: key, mode: 'exclusive' })
      }
    }
  })
  await start(storage)
  expect([...storage.drafts.keys()]).toEqual([from])
})

it('persists a racing edit and the source in the same transaction even if later writes fail', async () => {
  const storage = memory()
  storage.drafts.set(from, source)
  storage.drafts.set(to, { text: 'Existing', images: [], savedAt: 2 })
  const update = storage.update
  storage.update = async (...args) => {
    edit(to, { text: 'Existing + edit' }, 'immediate')
    await update(...args)
    storage.refuseWrites = true
  }
  await start(storage)
  expect([...storage.drafts.keys()]).toEqual([to])
  expect(storage.drafts.get(to)?.text).toBe('Existing + edit\n\nNote 1: move the arrow')
  expect(read(to).text).toBe('Existing + edit\n\nNote 1: move the arrow')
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
  const replay = localStorage.getItem(journal)!.replace(/"run":"[^"]+"/g, '"run":"older"')
  localStorage.setItem(journal, replay)
  await start(storage)
  expect(storage.drafts.get(to)?.text).toBe('Typed\n\nNote 1: move the arrow')
})
