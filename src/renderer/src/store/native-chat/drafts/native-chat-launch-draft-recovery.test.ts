// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { FILE_REFERENCE_NODE } from './native-chat-prompt-document-text'
import { pickedAudioFiles } from './native-chat-audio-references'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import {
  captureNativeChatComposerSubmission,
  setNativeChatComposerDraftOwnerResolver
} from './native-chat-composer-draft-memory'
import { moveNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-move'
import {
  journalNativeChatComposerDraftAddition as journalReturn,
  MAX_JOURNAL_ADDITIONS_CHARS
} from './native-chat-composer-draft-journal'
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
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import {
  detachNativeChatStagedFiles,
  isNativeChatStagedFileInScope,
  stageNativeChatDraftFile
} from './native-chat-draft-attachment-staging'
import {
  preparePendingLaunchDraftMove,
  recoverLoadedLaunchDrafts
} from './native-chat-launch-draft-recovery'
import { clearRestoredNativeChatPaths, restoredDraftPaths } from './native-chat-staged-upload-queue'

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
const path = '/client/clip.wav'
const token = '@/client/clip.wav'
const pill = { type: FILE_REFERENCE_NODE, attrs: { path, token, pickedFile: true } }
const clip = {
  text: token,
  document: { type: 'doc', content: [{ type: 'paragraph', content: [pill] }] }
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
  detachNativeChatStagedFiles(to)
  clearRestoredNativeChatPaths(to)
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

it('keeps a returned message at the input limit with its owner and an earlier copy count', async () => {
  // Older builds included a move's source owner inside the addition.
  journalReturn('earlier', { text: 'Try again', owner }, 1, 'Try again')
  const earlier = localStorage.getItem(journal)!
  journalReturn(to, { text: '' }, 2)
  const used = localStorage.getItem(journal)!.replace(',"priorCopies":1', '').length
  localStorage.setItem(journal, earlier)
  const text = 'x'.repeat(MAX_JOURNAL_ADDITIONS_CHARS - used)
  expect(journalReturn(to, { text: `${text}x` }, 2, undefined, owner)).toBe(false)
  expect(journalReturn(to, { text }, 2, undefined, owner)).toBe(true)
  localStorage.setItem(journal, priorRun())
  await start(memory(), null)
  expect(read(to).text).toBe(text)
  expect(read(to).owner).toEqual(owner)
  expect(read('earlier').owner).toBeUndefined()
})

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

it('keeps a second window’s audio pick when the first window already moved the chat', async () => {
  const disk = memory()
  const old = 'agent-session:old'
  disk.drafts.set(old, { text: 'Later edit', images: [], savedAt: 1 })
  await start(disk)
  // The first window moved an earlier revision with the same path typed as text.
  await disk.write(
    to,
    { text: token, images: [], savedAt: 2, owner },
    persistence.chatMoveDraftReceipt(old, to)
  )
  stageNativeChatDraftFile(to, path)
  edit(to, clip, 'deferred')
  moveNativeChatComposerDraft(old, to, owner)
  await settled()

  detachNativeChatStagedFiles(to)
  clearRestoredNativeChatPaths(to)
  await start(disk)
  const draft = read(to)
  expect(read(old).text).toBe('Later edit')
  expect(draft.text).toBe('@/client/clip.wav\n\n@/client/clip.wav')
  expect(pickedAudioFiles(draft.document, draft.text).picked.map((p) => p.start)).toEqual([19])
  expect(isNativeChatStagedFileInScope(to, path)).toBe(true)
})

it('keeps the destination audio pick when a launch appends the same path as text', async () => {
  const disk = memory()
  disk.drafts.set(from, { ...source, text: token })
  await start(disk, null)
  disk.drafts.set(to, {
    ...clip,
    owner,
    images: [],
    savedAt: 2,
    stagedAudio: { scope: to, paths: [path] }
  })
  setNativeChatComposerDraftOwnerResolver((key) => (key === to ? owner : undefined))
  await recoverLoadedLaunchDrafts()
  const draft = read(to)
  expect(draft.text).toBe('@/client/clip.wav\n\n@/client/clip.wav')
  expect(pickedAudioFiles(draft.document, draft.text).picked.map((p) => p.start)).toEqual([0])
  expect(isNativeChatStagedFileInScope(to, path)).toBe(true)
  expect(restoredDraftPaths.get(to)).toEqual(new Set([image.path, path]))
})

it.each(['checkpoint', 'journal'])(
  'recovers a pending audio pick beside an identical typed path from the launch %s',
  async (recovery) => {
    const disk = memory()
    await start(disk)
    edit(to, { text: token }, 'immediate')
    await settled()
    stageNativeChatDraftFile(from, path)
    edit(from, clip, 'deferred')
    if (recovery === 'checkpoint') {
      preparePendingLaunchDraftMove(from, to, owner)
      await settled()
    } else {
      disk.refuseWrites = true
      moveNativeChatComposerDraft(from, to, owner)
      const pending = priorRun()
      await settled()
      disk.refuseWrites = false
      localStorage.setItem(journal, pending)
    }
    detachNativeChatStagedFiles(from)
    detachNativeChatStagedFiles(to)
    await start(disk)
    const draft = read(to)
    expect(draft.text).toBe('@/client/clip.wav\n\n@/client/clip.wav')
    expect(pickedAudioFiles(draft.document, draft.text).picked.map((p) => p.start)).toEqual([19])
    expect(isNativeChatStagedFileInScope(to, path)).toBe(true)
    expect(isNativeChatStagedFileInScope(from, path)).toBe(false)
    expect(disk.drafts.get(to)?.stagedAudio).toEqual({ scope: to, paths: [path] })
  }
)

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

it.each([
  { picked: false, input: { text: 'Typed' }, expected: 'Typed\n\nNote 1: move the arrow' },
  { picked: true, input: clip, expected: '@/client/clip.wav\n\nNote 1: move the arrow' }
])(
  'holds writes made after the transaction read until durable (audio pick: $picked)',
  async ({ picked, input, expected }) => {
    const storage = memory()
    storage.drafts.set(from, source)
    const update = storage.update
    storage.update = async (...args) => {
      await update(...args)
      if (picked) {
        stageNativeChatDraftFile(to, path)
      }
      edit(to, input, 'immediate')
      window.dispatchEvent(new Event('pagehide'))
      storage.refuseWrites = true
    }
    await start(storage)
    expect(storage.drafts.get(to)?.text).toBe('Note 1: move the arrow')
    expect(read(to).text).toBe(expected)
    storage.refuseWrites = false
    detachNativeChatStagedFiles(to)
    localStorage.setItem(journal, priorRun())
    await start(storage)
    expect(storage.drafts.get(to)?.text).toBe(expected)
    expect(isNativeChatStagedFileInScope(to, path)).toBe(picked)
  }
)

it('does not delete a launch source whose targetSelection changed at the same savedAt', async () => {
  const cases = [
    {
      name: 'selection options changed',
      initial: {
        agent: 'codex' as const,
        options: { model: 'small' },
        pickedOnHost: 'ssh:box' as const
      },
      competing: {
        agent: 'codex' as const,
        options: { model: 'large' },
        pickedOnHost: 'ssh:box' as const
      }
    },
    {
      name: 'selection host changed',
      initial: {
        agent: 'codex' as const,
        options: { model: 'small' },
        pickedOnHost: 'ssh:box' as const
      },
      competing: {
        agent: 'codex' as const,
        options: { model: 'small' },
        pickedOnHost: 'local' as const
      }
    },
    {
      name: 'selection added where none existed',
      initial: undefined,
      competing: { agent: 'claude' as const, pickedOnHost: 'ssh:box' as const }
    }
  ]

  for (const { name, initial, competing } of cases) {
    const disk = memory()
    const initialDraft = {
      text: 'Note 1: move the arrow',
      images: [image],
      ...(initial ? { targetSelection: initial } : {}),
      savedAt: 1,
      launchMoveTarget
    }
    disk.drafts.set(from, initialDraft)
    await start(disk, null)

    const competingDraft = { ...initialDraft, targetSelection: competing }
    const { update } = disk
    disk.update = (scopeKey, apply, retire, receipts) => {
      disk.drafts.set(from, competingDraft)
      return update(scopeKey, apply, retire, receipts)
    }

    setNativeChatComposerDraftOwnerResolver((key) => (key === to ? owner : undefined))
    await recoverLoadedLaunchDrafts()
    expect(disk.drafts.get(from), name).toEqual(competingDraft)
    expect(disk.drafts.has(to), name).toBe(false)
  }
})

// Catches room messages lost, or saved once per room, when the window leaves before their answers.
it.each([1, 2])('returns the waiting messages of %i rooms in one save', async (count) => {
  const disk = memory()
  await start(disk)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const error = { code: 'backend_unavailable', message: 'gone' }
  vi.stubGlobal('api', { runtime: { call: async () => ({ id: 'x', ok: false, error }) } })
  const { sendBotGroupMessage } = await import('@/lib/bot-group-rpc')
  const rooms = Array.from({ length: count }, (_, index) => `bot-group:${index}`)
  edit(rooms[0], { text: 'Newer words' }, 'immediate')
  await settled()
  const sends = rooms.map((scope) => {
    const draft = { text: `Sent in ${scope}`, images: [image], savedAt: 1 }
    const post = { groupId: scope, revision: 1, messageId: scope, text: draft.text }
    return sendBotGroupMessage({ hostId: 'local' }, post, { scope, draft }).catch(() => null)
  })
  await vi.advanceTimersByTimeAsync(100)
  disk.refuseWrites = true
  const saved = vi.spyOn(localStorage, 'setItem')
  window.dispatchEvent(new Event('pagehide'))
  expect(saved).toHaveBeenCalledTimes(1)
  saved.mockRestore()
  const left = priorRun()
  await vi.advanceTimersByTimeAsync(6_000)
  await Promise.all(sends)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  localStorage.setItem(journal, left)
  disk.refuseWrites = false
  await start(disk)
  for (const [index, scope] of rooms.entries()) {
    const words = `Sent in ${scope}`
    expect(read(scope).text).toBe(index === 0 ? `Newer words\n\n${words}` : words)
    expect(read(scope).images).toEqual([image])
  }
})
