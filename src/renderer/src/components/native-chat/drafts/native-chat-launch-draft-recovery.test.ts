// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import {
  restoredImageChecks,
  setNativeChatComposerDraftOwnerResolver
} from './native-chat-composer-draft-memory'
import { moveNativeChatComposerDraft } from './native-chat-composer-draft-move'
import {
  flushNativeChatComposerDrafts,
  nativeChatComposerDraftWriteSettled,
  nativeChatComposerDraftWritesSettled
} from './native-chat-composer-draft-persistence'
import {
  deleteNativeChatComposerDraft,
  deleteNativeChatComposerDraftsOwnedBy
} from './native-chat-composer-draft-removal'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests,
  type NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { hasRestoredNativeChatDraftPaths } from './native-chat-draft-attachment-staging'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'
import { pendingPaneDraftRecoveries, previousPaneDrafts } from './native-chat-pane-draft-moves'

import {
  findStrandedLaunchDraftForScope,
  hasStrandedLaunchDraftOffers,
  withIdleLaunchDraft
} from './native-chat-launch-draft-checkpoint'
import {
  configureLaunchDraftRecovery,
  clearPendingLaunchDraftMove,
  dismissStrandedLaunchDraft,
  preparePendingLaunchDraftMove,
  recoverStrandedLaunchDrafts,
  restoreStrandedLaunchDraft
} from './native-chat-launch-draft-recovery'

const source = 'pending-worktree-creation:11111111-1111-4111-8111-111111111111'
const target = 'agent-session:launched'
const owner: NativeChatComposerDraftOwner = {
  workspaceId: 'repo::/work',
  executionHostId: 'ssh:box-1'
}
const hint = `orca:launchDraftMove:v1:${source}`
const selection = {
  agent: 'codex',
  options: { model: 'small' },
  pickedFromAgent: 'claude'
} as const
const journal = 'orca:nativeChatComposerDraftJournal:v1'
const launch = {
  text: '/review 1. Check the arrow [Pasted text](orca-paste:22222222-2222-4222-8222-222222222222)',
  images: [
    { id: 'original', path: '/images/shot.png' },
    { id: 'notes', path: '/native-chat-pastes/annotated.png' }
  ],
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
            text: ' 1. Check the arrow [Pasted text](orca-paste:22222222-2222-4222-8222-222222222222)'
          }
        ]
      }
    ]
  },
  owner
}

type Storage = ReturnType<typeof createMemoryNativeChatComposerDraftStorage>

async function restart(
  storage: Storage,
  context?: Parameters<typeof configureLaunchDraftRecovery>[0]
): Promise<void> {
  clearNativeChatComposerDraftsForTests()
  if (context) {
    configureLaunchDraftRecovery(context)
  }
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  await nativeChatComposerDraftWritesSettled()
}

async function begin() {
  const storage = createMemoryNativeChatComposerDraftStorage()
  await restart(storage)
  updateNativeChatComposerDraft(source, launch, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  return storage
}

afterEach(() => {
  vi.unstubAllGlobals()
  clearNativeChatComposerDraftsForTests()
  localStorage.clear()
})

it('keeps the only disk copy through a refused move even when journaling succeeded', async () => {
  const storage = await begin()
  storage.refuseWrites = true
  moveNativeChatComposerDraft(source, target, owner)
  await nativeChatComposerDraftWritesSettled()
  expect(localStorage.getItem(journal)).toContain('Check the arrow')
  expect(storage.drafts.get(source)).toMatchObject(launch)
  storage.refuseWrites = false
  flushNativeChatComposerDrafts()
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts.keys()]).toEqual([target])
  expect(storage.drafts.get(target)).toMatchObject(launch)
})

it('offers bare input explicitly without mutating the store or snapshot on read', async () => {
  const storage = await begin()
  const disk = createMemoryNativeChatComposerDraftStorage()
  disk.drafts.set(source, storage.drafts.get(source)!)
  moveNativeChatComposerDraft(source, target, owner)
  await nativeChatComposerDraftWritesSettled()
  localStorage.clear()
  await restart(disk)
  setNativeChatComposerDraftOwnerResolver((key) => (key === target ? owner : undefined))
  const snapshot = readNativeChatComposerDraft(target)
  expect(readNativeChatComposerDraft(target)).toBe(snapshot)
  expect(snapshot.text).toBe('')
  await nativeChatComposerDraftWritesSettled()
  expect([...disk.drafts.keys()]).toEqual([source])
  await recoverStrandedLaunchDrafts(ready)
  expect(findStrandedLaunchDraftForScope(target, owner)?.sourceScope).toBe(source)
  expect(await restoreStrandedLaunchDraft(source, target, owner)).toBe(true)
  expect(readNativeChatComposerDraft(target)).toMatchObject(launch)
  expect([...disk.drafts.keys()]).toEqual([target])
  expect(restoredImageChecks.get(target)?.map(({ image }) => image.id)).toEqual([
    'original',
    'notes'
  ])
  expect(hasRestoredNativeChatDraftPaths(target)).toBe(true)
  await restart(disk)
  expect(readNativeChatComposerDraft(target)).toMatchObject(launch)
})

it('keeps typed text independent until an owner explicitly restores a bare draft', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(source, { text: 'Launch', images: [], savedAt: 1, owner })
  await restart(storage)
  updateNativeChatComposerDraft(
    'agent-session:other',
    {
      text: 'Other',
      owner: { ...owner, executionHostId: 'local' }
    },
    'immediate'
  )
  updateNativeChatComposerDraft(target, { text: 'Existing', owner }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.get('agent-session:other')?.text).toBe('Other')
  expect(storage.drafts.get(target)?.text).toBe('Existing')
  expect(findStrandedLaunchDraftForScope(target, owner)?.sourceScope).toBe(source)
  expect(await restoreStrandedLaunchDraft(source, target, owner)).toBe(true)
  expect(storage.drafts.get(target)?.text).toBe('Existing\n\nLaunch')
  expect(storage.drafts.has(source)).toBe(false)
})

it('retires a source exactly once when only the target journal reached disk', async () => {
  const storage = await begin()
  const disk = createMemoryNativeChatComposerDraftStorage()
  disk.drafts.set(source, storage.drafts.get(source)!)
  const to = { ...owner, workspaceId: 'repo::/new' }
  moveNativeChatComposerDraft(source, target, to)
  const replay = localStorage.getItem(journal)!
  await nativeChatComposerDraftWritesSettled()
  localStorage.clear()
  localStorage.setItem(journal, replay.replace(/"run":"[^"]+"/g, '"run":"older"'))
  await restart(disk)
  expect(readNativeChatComposerDraft(target).text).toBe(launch.text)
  expect([...disk.drafts.keys()]).toEqual([target])
  await restart(disk)
  expect(readNativeChatComposerDraft(target)).toMatchObject({ ...launch, owner: to })
})

it('hydrates the exact destination after only the move hint survives', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  await restart(storage)
  updateNativeChatComposerDraft(source, { text: 'Keep me', owner }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  storage.refuseWrites = true
  moveNativeChatComposerDraft(source, target, owner)
  await nativeChatComposerDraftWritesSettled()
  localStorage.removeItem(journal)
  storage.refuseWrites = false
  await restart(storage)
  expect(readNativeChatComposerDraft('agent-session:other').text).toBe('')
  expect(readNativeChatComposerDraft(target).text).toBe('Keep me')
  await nativeChatComposerDraftWritesSettled()
  expect([...storage.drafts.keys()]).toEqual([target])
})

it('does not pick up live input before, during or after hydration', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(storage)
  updateNativeChatComposerDraft(source, launch, 'immediate')
  await hydrateNativeChatComposerDrafts()
  setNativeChatComposerDraftOwnerResolver(() => owner)
  expect(readNativeChatComposerDraft(target).text).toBe('')
  updateNativeChatComposerDraft(target, { text: 'Unrelated' }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.get(target)?.text).toBe('Unrelated')
  expect(storage.drafts.get(source)).toMatchObject(launch)
})

it('never adopts a UUID creation as a pane on startup', async () => {
  const storage = await begin()
  await restart(storage)
  expect(previousPaneDrafts.has(source)).toBe(false)
  expect(pendingPaneDraftRecoveries().has(source)).toBe(false)
})

it('forgets the pending input when its workspace is removed', async () => {
  const storage = await begin()
  await restart(storage)
  deleteNativeChatComposerDraftsOwnedBy(owner)
  setNativeChatComposerDraftOwnerResolver(() => owner)
  expect(readNativeChatComposerDraft(target).text).toBe('')
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.size).toBe(0)
  expect(hasStrandedLaunchDraftOffers()).toBe(false)
})

const ready = {
  hasLiveCreation: () => false,
  hasLiveDestinationSession: (id: string) => id === 'launched',
  isDestinationSessionCancelled: () => false
}

it('uses the pre-mount address after a kill and keeps the last edit and attachment checks', async () => {
  const storage = await begin()
  const to = { ...owner, workspaceId: 'repo::/new' }
  preparePendingLaunchDraftMove(source, target, to)
  updateNativeChatComposerDraft(
    source,
    { images: [...launch.images, { id: 'late', path: '/late.png' }] },
    'deferred'
  )
  await nativeChatComposerDraftWriteSettled(source)
  localStorage.clear()
  await restart(storage)
  await recoverStrandedLaunchDrafts(ready)
  expect([...storage.drafts.keys()]).toEqual([target])
  expect(storage.drafts.get(target)).toMatchObject({
    ...launch,
    owner: to,
    images: [...launch.images, { id: 'late', path: '/late.png' }]
  })
  expect(storage.drafts.get(target)?.launchMoveTarget).toBeUndefined()
  expect(restoredImageChecks.has(source)).toBe(false)
  expect(restoredImageChecks.get(target)?.map(({ image }) => image.id)).toEqual([
    'original',
    'notes',
    'late'
  ])
  expect(hasRestoredNativeChatDraftPaths(target)).toBe(true)
  await restart(storage)
  expect(readNativeChatComposerDraft(target).text).toBe(launch.text)
})

it('waits for a late tab and never inserts into a different chat in the same workspace', async () => {
  const storage = await begin()
  preparePendingLaunchDraftMove(source, target, owner)
  await nativeChatComposerDraftWritesSettled()
  await restart(storage, { ...ready, hasLiveDestinationSession: () => false })
  updateNativeChatComposerDraft('agent-session:other', { text: 'Independent', owner }, 'immediate')
  expect(readNativeChatComposerDraft(target).text).toBe('')
  expect(findStrandedLaunchDraftForScope(target, owner)?.sourceScope).toBe(source)
  await recoverStrandedLaunchDrafts(ready)
  expect(readNativeChatComposerDraft(target).text).toBe(launch.text)
  expect(readNativeChatComposerDraft('agent-session:other').text).toBe('Independent')
  expect(hasStrandedLaunchDraftOffers()).toBe(false)
})

it('offers cancelled launches only within their repo and host, and lets a user retry a refused restore', async () => {
  const storage = await begin()
  preparePendingLaunchDraftMove(source, target, owner)
  await nativeChatComposerDraftWritesSettled()
  await restart(storage, { ...ready, isDestinationSessionCancelled: () => true })
  const other = 'agent-session:replacement'
  const sameRepo = { ...owner, workspaceId: 'repo::/main' }
  const foreign = { ...owner, workspaceId: 'other::/main' }
  expect(readNativeChatComposerDraft(target).text).toBe('')
  expect(findStrandedLaunchDraftForScope(other, foreign)).toBeNull()
  expect(
    findStrandedLaunchDraftForScope(other, { ...owner, executionHostId: 'runtime:box-1' })
  ).toBeNull()
  expect(
    findStrandedLaunchDraftForScope('pane:11111111-1111-4111-8111-111111111111', owner)
  ).toBeNull()
  expect(findStrandedLaunchDraftForScope(other, sameRepo)?.sourceScope).toBe(source)
  expect(await restoreStrandedLaunchDraft(source, other, foreign)).toBe(false)
  storage.refuseWrites = true
  expect(await restoreStrandedLaunchDraft(source, other, sameRepo)).toBe(false)
  expect(storage.drafts.get(source)).toMatchObject(launch)
  expect(readNativeChatComposerDraft(other).text).toBe('')
  storage.refuseWrites = false
  expect(await restoreStrandedLaunchDraft(source, other, sameRepo)).toBe(true)
  expect([...storage.drafts.keys()]).toEqual([other])
  expect(storage.drafts.get(other)).toMatchObject({ ...launch, owner: sameRepo })
})

it('takes the newest unowned legacy draft only on request and persists dismissal', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set('pending-worktree-creation:older', { savedAt: 1, text: 'First', images: [] })
  storage.drafts.set(source, { savedAt: 2, text: 'Last', images: [] })
  await restart(storage)
  expect(readNativeChatComposerDraft(target).text).toBe('')
  expect(findStrandedLaunchDraftForScope(target, owner)?.draft.text).toBe('Last')
  await dismissStrandedLaunchDraft(source)
  await restart(storage)
  expect(findStrandedLaunchDraftForScope(target, owner)?.draft.text).toBe('First')
  expect(storage.drafts.has(source)).toBe(false)
})

it('respects active creation state even when a previous run already wrote a target', async () => {
  const storage = await begin()
  preparePendingLaunchDraftMove(source, target, owner)
  await nativeChatComposerDraftWritesSettled()
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(storage)
  configureLaunchDraftRecovery({ ...ready, hasLiveCreation: () => true })
  await hydrateNativeChatComposerDrafts()
  expect(hasStrandedLaunchDraftOffers()).toBe(false)
  expect([...storage.drafts.keys()]).toEqual([source])
})

it('leaves a creation held by another renderer intact even with a saved target', async () => {
  const storage = await begin()
  preparePendingLaunchDraftMove(source, target, owner)
  await nativeChatComposerDraftWritesSettled()
  vi.stubGlobal('navigator', {
    locks: {
      request: async (
        key: string,
        options: LockOptions,
        run: LockGrantedCallback<Promise<boolean>>
      ) =>
        run(
          key === `orca:${source}` && options.ifAvailable ? null : { name: key, mode: 'exclusive' }
        )
    }
  })
  await restart(storage)
  await recoverStrandedLaunchDrafts(ready)
  expect(hasStrandedLaunchDraftOffers()).toBe(false)
  expect([...storage.drafts.keys()]).toEqual([source])
})

it('does not overwrite typing that lands while a recovery transaction is in flight', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(source, {
    text: 'Launch',
    images: [{ id: 'new', path: '/new.png' }],
    savedAt: 1,
    owner
  })
  storage.drafts.set(target, {
    text: 'Existing',
    images: [{ id: 'old', path: '/old.png' }],
    savedAt: 2,
    owner
  })
  configureLaunchDraftRecovery(ready)
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  expect(findStrandedLaunchDraftForScope(target, owner)?.sourceScope).toBe(source)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const update = storage.update
  storage.update = async (...args) => {
    await update(...args)
    entered.resolve()
    await release.promise
  }
  const restoring = restoreStrandedLaunchDraft(source, target, owner)
  await entered.promise
  updateNativeChatComposerDraft(target, { text: 'Existing + typed' }, 'immediate')
  release.resolve()
  await restoring
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.get(target)?.text).toBe('Existing + typed\n\nLaunch')
  expect(storage.drafts.get(target)?.images.map(({ id }) => id)).toEqual(['old', 'new'])
  expect(storage.drafts.has(source)).toBe(false)
})

it('clears a failed destination on retry and never revives an explicitly cancelled creation', async () => {
  const storage = await begin()
  preparePendingLaunchDraftMove(source, target, owner)
  clearPendingLaunchDraftMove(source)
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.get(source)).toMatchObject(launch)
  expect(storage.drafts.get(source)?.launchMoveTarget).toBeUndefined()
  preparePendingLaunchDraftMove(source, 'agent-session:second', owner)
  deleteNativeChatComposerDraft(source)
  await nativeChatComposerDraftWritesSettled()
  await restart(storage)
  expect(storage.drafts.size).toBe(0)
  expect(hasStrandedLaunchDraftOffers()).toBe(false)
})

it('removes an offer by its new workspace even before the session arrives', async () => {
  const storage = await begin()
  const to = { ...owner, workspaceId: 'repo::/new' }
  preparePendingLaunchDraftMove(source, target, to)
  await nativeChatComposerDraftWritesSettled()
  await restart(storage, { ...ready, hasLiveDestinationSession: () => false })
  expect(findStrandedLaunchDraftForScope(target, to)?.sourceScope).toBe(source)
  deleteNativeChatComposerDraftsOwnedBy(to)
  await nativeChatComposerDraftWritesSettled()
  expect(hasStrandedLaunchDraftOffers()).toBe(false)
  expect(storage.drafts.size).toBe(0)
})

it('checkpoints the source before the target write when localStorage is full', async () => {
  const storage = await begin()
  const disk = createMemoryNativeChatComposerDraftStorage()
  const write = storage.write
  storage.write = (...args) => {
    if (args[0] === target) {
      for (const [key, draft] of storage.drafts) {
        disk.drafts.set(key, draft)
      }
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
  const to = { ...owner, workspaceId: 'repo::/new' }
  moveNativeChatComposerDraft(source, target, to)
  expect(readNativeChatComposerDraft(target)).toMatchObject({ ...launch, owner: to })
  await nativeChatComposerDraftWritesSettled()
  expect([...disk.drafts.keys()]).toEqual([source])
  expect([...storage.drafts.keys()]).toEqual([target])
  expect(disk.drafts.get(source)?.launchMoveTarget).toEqual({ destinationScope: target, owner: to })
  vi.unstubAllGlobals()
  await restart(disk)
  expect([...disk.drafts.keys()]).toEqual([target])
  expect(disk.drafts.get(target)).toMatchObject({ ...launch, owner: to })
  expect(readNativeChatComposerDraft(target)).toMatchObject({ ...launch, owner: to })
})

it('keeps an edited destination free of cleared document, skill, pasted files and selection', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(source, { ...launch, targetSelection: selection, savedAt: 1 })
  const edited = { text: `${launch.text} edited`, images: launch.images, owner }
  storage.drafts.set(target, { ...edited, savedAt: 2 })
  await restart(storage, ready)
  expect(await restoreStrandedLaunchDraft(source, target, owner)).toBe(true)
  expect(storage.drafts.get(target)).toEqual({ ...edited, savedAt: expect.any(Number) })
  expect(readNativeChatComposerDraft(target)).toEqual({ ...edited, savedAt: expect.any(Number) })
})

it('does not append a skill twice when the destination is already plain text', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(source, {
    text: '/review',
    images: [],
    savedAt: 1,
    skillOrigin: '/review',
    document: {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'nativeChatSkill', attrs: { token: '/review' } }] }
      ]
    }
  })
  storage.drafts.set(target, { text: '/review', images: [], savedAt: 2 })
  await restart(storage, ready)
  expect(await restoreStrandedLaunchDraft(source, target, owner)).toBe(true)
  expect(storage.drafts.get(target)?.text).toBe('/review')
  expect(storage.drafts.get(target)?.document).toBeUndefined()
})

it('respects a cleared selection when identical rich text is already at the destination', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const draft = { text: launch.text, document: launch.document, images: [], owner }
  storage.drafts.set(source, { ...draft, targetSelection: selection, savedAt: 1 })
  storage.drafts.set(target, { ...draft, savedAt: 2 })
  await restart(storage, ready)
  expect(await restoreStrandedLaunchDraft(source, target, owner)).toBe(true)
  expect(storage.drafts.get(target)?.targetSelection).toBeUndefined()
  expect(readNativeChatComposerDraft(target).document).toEqual(launch.document)
})

it('retires a replayed source without appending it to a concurrent edit a second time', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const saved = { text: 'Already sent', images: [], savedAt: 1, owner }
  storage.drafts.set(source, saved)
  await restart(storage, ready)
  expect(await restoreStrandedLaunchDraft(source, target, owner)).toBe(true)
  storage.drafts.set(source, saved)
  await restart(storage, ready)
  const update = storage.update
  storage.update = async (...args) => {
    await update(...args)
    updateNativeChatComposerDraft(target, { text: 'New typing' }, 'immediate')
  }
  expect(await restoreStrandedLaunchDraft(source, target, owner)).toBe(true)
  await nativeChatComposerDraftWritesSettled()
  expect(readNativeChatComposerDraft(target).text).toBe('New typing')
  expect(storage.drafts.get(target)?.text).toBe('New typing')
  expect(storage.drafts.has(source)).toBe(false)
})

it('writes no hint for empty input and keeps the address for the first real edit', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  await restart(storage)
  preparePendingLaunchDraftMove(source, target, owner)
  expect(localStorage.getItem(hint)).toBeNull()
  updateNativeChatComposerDraft(source, { text: 'Late' }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.get(source)?.launchMoveTarget).toEqual({ destinationScope: target, owner })
  expect(localStorage.getItem(hint)).toContain(target)
})

it('prunes only orphan hints, leaving live, locked and offered creations intact', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const prefix = 'orca:launchDraftMove:v1:pending-worktree-creation:'
  const route = JSON.stringify({ destinationScope: target, owner })
  storage.drafts.set(source, { text: 'Offered', images: [], savedAt: 1 })
  for (const key of [hint, `${prefix}orphan`, `${prefix}live`, `${prefix}locked`, 'other']) {
    localStorage.setItem(key, route)
  }
  vi.stubGlobal('navigator', {
    locks: {
      request: async (
        key: string,
        _options: LockOptions,
        run: LockGrantedCallback<Promise<boolean>>
      ) =>
        run(
          key === 'orca:pending-worktree-creation:locked' ? null : { name: key, mode: 'exclusive' }
        )
    }
  })
  await restart(storage, {
    ...ready,
    hasLiveCreation: (id) => id === 'live',
    hasLiveDestinationSession: () => false
  })
  expect(localStorage.getItem(`${prefix}orphan`)).toBeNull()
  for (const key of [hint, `${prefix}live`, `${prefix}locked`, 'other']) {
    expect(localStorage.getItem(key)).toBe(route)
  }
})

it('holds the creation lock and address across clearing and retyping until removal', async () => {
  const storage = await begin()
  preparePendingLaunchDraftMove(source, target, owner)
  updateNativeChatComposerDraft(source, { text: '', images: [], document: undefined }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.has(source)).toBe(false)
  expect(localStorage.getItem(hint)).toContain(target)
  expect(await withIdleLaunchDraft(source, async () => true)).toBe(false)
  updateNativeChatComposerDraft(source, { text: 'Replacement' }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.get(source)?.launchMoveTarget).toEqual({ destinationScope: target, owner })
  deleteNativeChatComposerDraft(source)
  await nativeChatComposerDraftWritesSettled()
  expect(await withIdleLaunchDraft(source, async () => true)).toBe(true)
  expect(localStorage.getItem(hint)).toBeNull()
})

it('replays a journal-only move containing only the selected agent and model', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  await restart(storage)
  updateNativeChatComposerDraft(source, { targetSelection: selection, owner }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  moveNativeChatComposerDraft(source, target, owner)
  const replay = localStorage.getItem(journal)!
  await nativeChatComposerDraftWritesSettled()
  localStorage.setItem(journal, replay.replace(/"run":"[^"]+"/g, '"run":"older"'))
  const disk = createMemoryNativeChatComposerDraftStorage()
  await restart(disk)
  expect(disk.drafts.get(target)?.targetSelection).toEqual(selection)
  expect(readNativeChatComposerDraft(target).targetSelection).toEqual(selection)
})

it('preserves the chosen agent when appending over a draft before hydration', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.drafts.set(target, { text: 'Earlier', images: [], savedAt: 1 })
  setNativeChatComposerDraftStorageForTests(storage)
  appendToNativeChatComposerDraft(target, { text: 'Launch', targetSelection: selection }, owner)
  await hydrateNativeChatComposerDrafts()
  await nativeChatComposerDraftWritesSettled()
  expect(storage.drafts.get(target)?.text).toBe('Earlier\n\nLaunch')
  expect(storage.drafts.get(target)?.targetSelection).toEqual(selection)
  expect(readNativeChatComposerDraft(target).targetSelection).toEqual(selection)
})
