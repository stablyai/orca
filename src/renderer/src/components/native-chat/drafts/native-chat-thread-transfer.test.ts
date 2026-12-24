// @vitest-environment happy-dom
import { resolveRetirement } from './thread-receipt-recovery'
import { withThreadSend } from './thread-first-send'
import { markThreadTarget } from './thread-send-transactions'
import { installNativeChatDraftRecord } from './native-chat-composer-draft-memory'
import { threadDestinationDirectory, threadDestinationPosition } from './thread-draft-receipts'
import { it, expect, afterEach, vi } from 'vitest'
import { verifyRestoredNativeChatComposerDraftImages } from './native-chat-composer-draft-image-check'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from './native-chat-composer-draft-storage'
import { threadDraftTransactions, THREAD_DRAFT_GUARD } from './native-chat-thread-transfer'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { moveNativeChatComposerDraft } from './native-chat-composer-draft-move'
import { readNativeChatComposerDraft } from './native-chat-composer-draft-store'
import {
  stageNativeChatDraftFile,
  getNativeChatStagedFilePaths
} from './native-chat-draft-attachment-staging'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'

afterEach(() => {
  clearNativeChatComposerDraftsForTests()
  localStorage.clear()
})
it('isolates a copied draft before journal replay and blocks a legacy move before staging or deleting', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const thread = threadDraftTransactions(async () => {
    throw new Error('no live connection during recovery')
  })
  storage.thread = thread
  const from = 'agent-session:original'
  const to = 'agent-session:copy'
  const draft = { text: 'before', images: [{ id: 'file', path: '/local/file.png' }], savedAt: 3 }
  storage.drafts.set(from, draft)
  storage.drafts.set(to, draft)
  thread.restore(['thread-transfer-v1', 'id'], {
    id: 'id',
    from,
    to,
    copied: true,
    fromRevision: 0,
    toRevision: 0,
    history: 'null',
    workspace: 'workspace',
    profile: 'profile',
    source: draft,
    target: draft
  })
  const journal = JSON.stringify([
    { scopeKey: from, at: 4, draft: null },
    { scopeKey: to, at: 5, draft: { ...draft, text: 'other window', savedAt: 5 } }
  ])
  localStorage.setItem('orca:nativeChatComposerDraftJournal:v1', journal)
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
  stageNativeChatDraftFile(from, '/local/file.png')
  expect(await moveNativeChatComposerDraft(from, to)).toBe(false)
  expect(readNativeChatComposerDraft(from).text).toBe('before')
  expect(readNativeChatComposerDraft(to).text).toBe('before')
  expect(getNativeChatStagedFilePaths(from)).toEqual(['/local/file.png'])
  expect(getNativeChatStagedFilePaths(to)).toEqual([])
  expect(localStorage.getItem('orca:nativeChatComposerDraftJournal:v1')).toBe(journal)
  vi.stubGlobal('api', { fs: { pathExists: async () => false } })
  try {
    await verifyRestoredNativeChatComposerDraftImages(to)
    expect(readNativeChatComposerDraft(to).images).toEqual([
      { id: 'file', path: '', unavailableName: 'file.png' }
    ])
  } finally {
    vi.unstubAllGlobals()
  }
})
it('never replays an unloaded stale edit across a guard revision or tombstone', () => {
  const thread = threadDraftTransactions(async () => {
    throw new Error('no live connection')
  })
  const key = 'agent-session:new-thread'
  thread.restore([THREAD_DRAFT_GUARD, key], { revision: 4 })
  expect(thread.journalSafe(key, 2)).toBe(false)
  expect(thread.journalSafe(key, 4)).toBe(true)
  thread.restore([THREAD_DRAFT_GUARD, key], { revision: 5, retired: true })
  expect(thread.journalSafe(key, 5)).toBe(false)
})

it.each(['agent-setup:form', 'pending-worktree-creation:pending', 'agent-session:stand-in'])(
  'does not acknowledge or detach %s before hydration and a committed write',
  async (from) => {
    const storage = createMemoryNativeChatComposerDraftStorage()
    const to = 'agent-session:opened'
    const gate = Promise.withResolvers<void>()
    const read = storage.loadAll
    storage.loadAll = async () => {
      await gate.promise
      return read()
    }
    const source = { text: 'held', images: [{ id: 'png', path: '/held.png' }], savedAt: 7 }
    if (!from.startsWith('agent-setup:')) {
      storage.drafts.set(from, source)
    }
    storage.drafts.set(to, { text: 'existing', images: [], savedAt: 1 })
    setNativeChatComposerDraftStorageForTests(storage)
    stageNativeChatDraftFile(from, '/held.png')
    storage.refuseWrites = true
    const moving = moveNativeChatComposerDraft(from, to)
    gate.resolve()
    expect(await moving).toBe(false)
    expect(getNativeChatStagedFilePaths(from)).toEqual(['/held.png'])
    expect(readNativeChatComposerDraft(to).text).toBe('existing')
    if (!from.startsWith('agent-setup:')) {
      expect(storage.drafts.get(from)).toEqual(source)
      storage.refuseWrites = false
      expect(await moveNativeChatComposerDraft(from, to)).toBe(true)
      expect(storage.drafts.has(from)).toBe(false)
      expect(readNativeChatComposerDraft(to).text).toContain('held')
      expect(readNativeChatComposerDraft(to).images[0]?.path).toBe('/held.png')
    }
  }
)

it('keeps a range on the destination and resolves the task root rather than its member', () => {
  expect(threadDestinationDirectory({ path: '/task/module', taskFolderRoot: ' /task ' })).toBe(
    '/task'
  )
  expect(threadDestinationPosition('dst', { from: 2, to: 6 })).toEqual({
    at: 'selection',
    from: 2,
    to: 6,
    pending: true,
    target: 'dst'
  })
})

it('lets ordinary chats send before hydration and refuses a stale protected text or goal snapshot', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  storage.thread = threadDraftTransactions(async () => {
    throw new Error('no DB needed')
  })
  setNativeChatComposerDraftStorageForTests(storage)
  const key = 'agent-session:first-message'
  const normal = async () => 'normal'
  const submit = async () => 'sent'
  const refused = () => 'kept'
  expect(
    await withThreadSend(key, true, normal, submit, refused, async () => {
      throw new Error('offline')
    })
  ).toBe('normal')
  await hydrateNativeChatComposerDrafts()
  markThreadTarget(key)
  for (const text of ['message', '/goal A']) {
    const wait = Promise.withResolvers<void>()
    const entered = Promise.withResolvers<void>()
    installNativeChatDraftRecord(key, { text, images: [], savedAt: 1 })
    const result = withThreadSend(key, true, normal, submit, refused, async () => {
      entered.resolve()
      await wait.promise
      return { eligible: false, protected: true }
    })
    await entered.promise
    installNativeChatDraftRecord(key, { text: 'B', images: [], savedAt: 2 })
    wait.resolve()
    expect(await result).toBe('kept')
    expect(readNativeChatComposerDraft(key).text).toBe('B')
  }
})

it('keeps the source and durable merged draft if the destination changes before copy completion', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const from = 'agent-session:source'
  const to = 'agent-session:destination'
  const source = { text: 'source', images: [{ id: 'image', path: '/image.png' }], savedAt: 3 }
  storage.drafts.set(from, source)
  storage.drafts.set(to, { text: 'previous', images: [], savedAt: 4 })
  const update = storage.update
  storage.update = async (...args) => {
    await update(...args)
    installNativeChatDraftRecord(to, { text: 'late', images: [], savedAt: 5 })
  }
  setNativeChatComposerDraftStorageForTests(storage)
  expect(await moveNativeChatComposerDraft(from, to)).toBe(false)
  expect(readNativeChatComposerDraft(to).text).toBe('late')
  const restarted = await storage.loadAll()
  expect(restarted.get(from)).toEqual(source)
  expect(storage.drafts.get(to)?.text).toContain('source')
  expect(storage.drafts.get(to)?.text).toContain('previous')
  expect(storage.drafts.get(to)?.images).toEqual(source.images)
})

it('returns to the source only after a definitive refusal while still on the target', async () => {
  let tab = 'target'
  const active = () => tab === 'target'
  const restore = () => {
    tab = 'source'
  }
  expect(
    await resolveRetirement(
      async () => {
        throw new Error('offline')
      },
      active,
      restore
    )
  ).toBeUndefined()
  expect(tab).toBe('target')
  const pending = Promise.withResolvers<{ retired: boolean }>()
  const switching = resolveRetirement(() => pending.promise, active, restore)
  tab = 'elsewhere'
  pending.resolve({ retired: true })
  expect(await switching).toBe(true)
  expect(tab).toBe('elsewhere')
  tab = 'target'
  const denied = async () => ({ retired: false })
  await resolveRetirement(denied, active, restore)
  expect(tab).toBe('source')
  tab = 'elsewhere'
  await resolveRetirement(denied, active, restore)
  expect(tab).toBe('elsewhere')
})

it('finishes a copied handoff after a failed deletion without duplicating text or attachments', async () => {
  const storage = createMemoryNativeChatComposerDraftStorage()
  const from = 'agent-session:source'
  const to = 'agent-session:destination'
  const source = { text: 'source', images: [{ id: 'image', path: '/original.png' }], savedAt: 1 }
  storage.drafts.set(from, source)
  storage.drafts.set(to, { text: 'previous', images: [], savedAt: 2 })
  storage.thread = threadDraftTransactions(async () => {
    throw new Error('unexpected direct database access')
  })
  const update = storage.update
  storage.update = async (...args) => {
    if (args[4]?.copy === false) {
      throw new DOMException('delete aborted', 'AbortError')
    }
    await update(...args)
  }
  setNativeChatComposerDraftStorageForTests(storage)
  expect(await moveNativeChatComposerDraft(from, to)).toBe(false)
  expect(storage.drafts.get(from)).toEqual(source)
  const copied = storage.drafts.get(to)!
  expect(copied.text.match(/source/g)).toHaveLength(1)
  storage.update = update
  expect(await moveNativeChatComposerDraft(from, to)).toBe(true)
  expect(storage.drafts.has(from)).toBe(false)
  expect(storage.drafts.get(to)).not.toHaveProperty('handoffReceipt')
  expect(storage.drafts.get(to)?.text).toBe(copied.text)
  expect(readNativeChatComposerDraft(to).images).toEqual(source.images)
  expect(readNativeChatComposerDraft(to).text).toBe(copied.text)
})
