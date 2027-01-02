// Guards against losing a task whose create failed after the launcher closed, or sending it twice.
import { beforeEach, expect, it, vi } from 'vitest'
import {
  launcherMessage,
  readLauncherFiles,
  sendableLauncherPhotoBytes
} from './launcher-bot-photos'

const storage: {
  readable: boolean
  writable: boolean
  onWrite: null | ((key: string, value: unknown) => boolean | void)
} = vi.hoisted(() => ({
  readable: true,
  writable: true,
  onWrite: null
}))
const store = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../../drafts/host-draft-backend', () => ({
  hostDraftBackend: (key: string) => ({
    read: async () =>
      storage.readable ? { ok: true, value: store.get(key) ?? null } : { ok: false },
    write: async (value: unknown) => {
      if (!storage.writable || storage.onWrite?.(key, value) === false) {
        return false
      }
      store.set(key, value)
      return true
    }
  })
}))
const asyncValues = vi.hoisted(() => new Map<string, string>())
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => asyncValues.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      asyncValues.set(key, value)
    },
    removeItem: async (key: string) => {
      asyncValues.delete(key)
    }
  }
}))
vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => true }) },
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios ?? spec.default }
}))
vi.mock('../../terminal/history/terminal-input-history', () => ({
  recordTerminalInputHistory: () => {}
}))

const row = { key: 'host\0draft:workspaceCreate::host', hostId: 'host' }
const text = { prompt: 'fix the bug', note: 'urgent', attachments: '' }
const saved = () => store.get(row.key)

/** The launcher in a newly started app, on what the last one saved. */
async function launchApp() {
  vi.resetModules()
  const drafts = await import('../../drafts/durable-draft-fields')
  const sends = await import('./launcher-sent-drafts')
  await drafts.loadDurableDraftFields(row.key, row.hostId)
  return {
    ...sends,
    ...(await import('./move-launcher-draft')),
    retry: () => drafts.loadDurableDraftFields(row.key, row.hostId, 'retry'),
    type: (field: string, value: string) =>
      drafts.updateDurableDraftField(row.key, field, value, row.hostId),
    save: () => drafts.persistDurableDraftFields(row.key)
  }
}

async function sendTask() {
  const app = await launchApp()
  app.type('prompt', text.prompt)
  app.type('note', text.note)
  const sent = app.sendLauncherDraft(row, text)
  await app.save()
  expect(saved()).not.toHaveProperty('prompt')
  return { app, sent }
}

beforeEach(() => {
  store.clear()
  asyncValues.clear()
  storage.readable = true
  storage.writable = true
  storage.onWrite = null
})

it('puts a failed task back before what was typed since', async () => {
  const { app, sent } = await sendTask()
  app.type('prompt', 'next task')
  await sent.finish({ restore: 'all', notice: 'No disk space' })
  expect(saved()).toEqual({
    prompt: 'fix the bug\n\nnext task',
    note: 'urgent',
    notice: 'No disk space'
  })
})

it('puts back a branch picked without text only along with its project', async () => {
  const source = {
    name: 'fix-login',
    autoName: '',
    linkedWorkItem: null,
    base: { baseBranch: 'origin/login' },
    branch: { refName: 'origin/login', localBranchName: 'login' },
    reuseEligibleBranch: null,
    reuseSelectedBranch: false,
    branchCreateIntent: false,
    forkPushWarning: null
  }
  const app = await launchApp()
  const { hasRestoredSource, holdLauncherSource } = await import('./launcher-restored-source')
  const blank = { prompt: '', note: '', attachments: '' }
  const release = holdLauncherSource(row.key)
  await app.sendLauncherDraft(row, blank, 'project A', source).finish({ restore: 'all' })
  // The open form's branch was typed for another project.
  expect(saved()).toBeUndefined()
  expect(hasRestoredSource(row.key)).toBe(false)

  // Without its project, the text would be saved under whichever one the open form shows.
  const task = { prompt: 'fix the bug', note: '', attachments: '' }
  await app.sendLauncherDraft(row, task, 'project A', source).finish({ restore: 'all' })
  expect(saved()).toEqual({ project: 'project A', prompt: 'fix the bug' })
  expect(hasRestoredSource(row.key)).toBe(false)
  app.type('project', '')
  app.type('prompt', '')
  release()

  await app.sendLauncherDraft(row, blank, 'project A', source).finish({ restore: 'all' })
  expect(saved()).toEqual({ project: 'project A' })
  expect(hasRestoredSource(row.key)).toBe(true)

  app.type('prompt', 'task')
  await app.save()
  store.set('other\0draft:workspaceCreate::other', { prompt: 'moving' })
  const drafts = await import('../../drafts/durable-draft-fields')
  await drafts.loadDurableDraftFields('other\0draft:workspaceCreate::other', 'other')
  await app.moveLauncherDraft('other', 'host', (id) => `files on ${id}`, 'project B')
  expect(saved()).toMatchObject({ project: 'project B' })
  expect(hasRestoredSource(row.key)).toBe(false)
})

it('keeps nothing of a task that was sent', async () => {
  const { sent } = await sendTask()
  await sent.finish({})
  expect(saved()).toBeNull()
})

it('brings a task back when the app was closed during its create', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 0 })
  try {
    const { sent } = await sendTask()
    await sent.ask()
    const app = await launchApp()
    app.recoverCutOffSends(row)
    await app.save()
    expect(saved()).not.toHaveProperty('prompt')
    vi.setSystemTime(11 * 60_000)
    app.recoverCutOffSends(row)
    await app.save()
    expect(saved()).toMatchObject({ prompt: 'fix the bug', note: 'urgent' })
    expect(saved()).not.toHaveProperty('sending')
  } finally {
    vi.useRealTimers()
  }
})

it('brings a task back at once when the app was closed before the computer was asked', async () => {
  await sendTask()
  const app = await launchApp()
  app.recoverCutOffSends(row)
  await app.save()
  expect(saved()).toEqual({ prompt: 'fix the bug', note: 'urgent' })
})

it('keeps a task typed on another screen when a start that outlived its launcher is answered', async () => {
  const app = await launchApp()
  const { launcherStartKey, reserveLauncherStartId, stopAwaitingLauncherStart } =
    await import('./launcher-start-id')
  app.type('prompt', text.prompt)
  const { id } = await reserveLauncherStartId(row.key, 'workspace', text.prompt)
  const sent = app.sendLauncherDraft(row, { ...text, note: '' })
  await sent.ask()
  expect(saved()).not.toHaveProperty('start')
  expect(store.get(launcherStartKey(row.key))).toHaveProperty('start')
  store.set(row.key, { ...Object(saved()), prompt: 'next task' })
  stopAwaitingLauncherStart(id)
  await sent.finish({ spentStartId: id })
  expect(saved()).toEqual({ prompt: 'next task' })
  expect(store.get(launcherStartKey(row.key))).toBeNull()
})

it('keeps a near-limit prompt and reuses its start id across app restart', async () => {
  const { DEVICE_STORE_MAX_VALUE_LENGTH, encodeDeviceStoreValue } =
    await import('../../device-store/device-store-value-codec')
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
  let state = 0x12345678
  const nearLimitPrompt = Array.from({ length: 508_420 }, () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return alphabet[(state >>> 0) & 63]!
  }).join('')
  expect(encodeDeviceStoreValue({ prompt: nearLimitPrompt }).length).toBeLessThanOrEqual(
    DEVICE_STORE_MAX_VALUE_LENGTH
  )
  expect(
    encodeDeviceStoreValue({
      prompt: nearLimitPrompt,
      start: JSON.stringify({
        id: 'op-1234567890-abcdef',
        target: 'workspace',
        textHash: '0123456789abcdef'
      })
    }).length
  ).toBeGreaterThan(DEVICE_STORE_MAX_VALUE_LENGTH)

  const app = await launchApp()
  app.type('prompt', nearLimitPrompt)
  await app.save()
  expect(saved()).toEqual({ prompt: nearLimitPrompt })

  const { launcherStartKey, reserveLauncherStartId } = await import('./launcher-start-id')
  const startKey = launcherStartKey(row.key)
  const first = await reserveLauncherStartId(row.key, 'workspace', nearLimitPrompt)
  expect(first.again).toBe(false)
  expect(saved()).toEqual({ prompt: nearLimitPrompt })
  expect(store.get(startKey)).toHaveProperty('start')

  // Reopen the app mid-start: both the near-limit prompt and the reserved start id survive.
  await launchApp()
  const { readDurableDraftFields } = await import('../../drafts/durable-draft-fields')
  const { releaseLauncherStartId, reserveLauncherStartId: reserveAgain } =
    await import('./launcher-start-id')
  expect(readDurableDraftFields(row.key).prompt).toBe(nearLimitPrompt)
  const second = await reserveAgain(row.key, 'workspace', nearLimitPrompt)
  expect(second).toEqual({ id: first.id, again: true })

  // Releasing a spent start clears the sibling row without touching the prompt row,
  // unless the same id is still actively awaiting a reply.
  await releaseLauncherStartId(row.key, first.id)
  expect(store.get(startKey)).toHaveProperty('start')
  const { stopAwaitingLauncherStart } = await import('./launcher-start-id')
  stopAwaitingLauncherStart(first.id)
  await releaseLauncherStartId(row.key, first.id)
  expect(store.get(startKey)).toBeNull()
  expect(saved()).toEqual({ prompt: nearLimitPrompt })

  // A transient mount read failure on the sibling row does not block retry reuse or clear.
  const third = await reserveAgain(row.key, 'workspace', nearLimitPrompt)
  expect(third.again).toBe(false)
  expect(store.get(startKey)).toHaveProperty('start')
  await launchApp()
  const draftsAfterFail = await import('../../drafts/durable-draft-fields')
  storage.readable = false
  try {
    expect(await draftsAfterFail.loadDurableDraftFields(startKey, row.hostId)).toBe(false)
  } finally {
    storage.readable = true
  }
  const recovered = await import('./launcher-start-id')
  expect(await recovered.reserveLauncherStartId(row.key, 'workspace', nearLimitPrompt)).toEqual({
    id: third.id,
    again: true
  })
  recovered.stopAwaitingLauncherStart(third.id)

  // Clearing a prompt or sending another task after cold restart clears the sibling row even before it loaded.
  const reopened = await launchApp()
  reopened.type('prompt', '')
  const restarted = await import('./launcher-start-id')
  restarted.forgetClearedLauncherStart(row.key)
  await restarted.flushLauncherStart(row.key)
  expect(store.get(startKey)).toBeNull()

  const fourth = await restarted.reserveLauncherStartId(row.key, 'workspace', 'another task')
  restarted.stopAwaitingLauncherStart(fourth.id)
  expect(store.get(startKey)).toHaveProperty('start')
  await launchApp()
  const afterRestart = await import('./launcher-start-id')
  afterRestart.forgetEarlierLauncherStart(row.key)
  await afterRestart.flushLauncherStart(row.key)
  expect(store.get(startKey)).toBeNull()

  // Legacy start saved inside the prompt row is migrated to the sibling row on reuse and flushed on release.
  const { draftTextHash } = await import('../../drafts/durable-draft-rows')
  const { structuredSessionOperationId } =
    await import('../../session/native-chat/agent-session/structured-session-operation-id')
  const legacyId = structuredSessionOperationId()
  store.set(row.key, {
    prompt: 'legacy task',
    start: JSON.stringify({
      id: legacyId,
      target: 'workspace',
      textHash: draftTextHash('legacy task')
    })
  })
  await launchApp()
  const migratedStart = await import('./launcher-start-id')
  expect(await migratedStart.reserveLauncherStartId(row.key, 'workspace', 'legacy task')).toEqual({
    id: legacyId,
    again: true
  })
  expect(saved()).toEqual({ prompt: 'legacy task' })
  expect(store.get(startKey)).toHaveProperty('start')
  migratedStart.stopAwaitingLauncherStart(legacyId)
  await migratedStart.releaseLauncherStartId(row.key, legacyId)
  expect(saved()).toEqual({ prompt: 'legacy task' })
  expect(store.get(startKey)).toBeNull()

  // Clearing a prompt also clears a start id written by another screen after the sibling row loaded empty.
  store.set(startKey, {
    start: JSON.stringify({
      id: structuredSessionOperationId(),
      target: 'workspace',
      textHash: draftTextHash('legacy task')
    })
  })
  const draftsNow = await import('../../drafts/durable-draft-fields')
  draftsNow.updateDurableDraftField(row.key, 'prompt', '', row.hostId)
  migratedStart.forgetClearedLauncherStart(row.key)
  await migratedStart.flushLauncherStart(row.key)
  expect(store.get(startKey)).toBeNull()

  // Reserving flushes pending debounced typing and stays intact across a concurrent release of an earlier id.
  draftsNow.updateDurableDraftField(row.key, 'prompt', 'debounced edit', row.hostId)
  const fifth = await migratedStart.reserveLauncherStartId(row.key, 'workspace', 'debounced edit')
  expect(saved()).toEqual({ prompt: 'debounced edit' })
  migratedStart.stopAwaitingLauncherStart(fifth.id)
  const [, sixth] = await Promise.all([
    migratedStart.releaseLauncherStartId(row.key, fifth.id),
    migratedStart.reserveLauncherStartId(row.key, 'workspace', 'concurrent next')
  ])
  expect(sixth.again).toBe(false)
  expect(JSON.parse(String(Object(store.get(startKey)).start))).toMatchObject({ id: sixth.id })
})

it('deletes the start id row before clearing the prompt or sending row', async () => {
  const app = await launchApp()
  const { launcherStartKey, reserveLauncherStartId, stopAwaitingLauncherStart } =
    await import('./launcher-start-id')
  const startKey = launcherStartKey(row.key)

  // 1. Backgrounded finish: start-id deletion must land before sending is cleared.
  app.type('prompt', text.prompt)
  const first = await reserveLauncherStartId(row.key, 'workspace', text.prompt)
  const sent = app.sendLauncherDraft(row, { ...text, note: '' })
  await sent.ask()
  stopAwaitingLauncherStart(first.id)

  const writes: { key: string; value: unknown }[] = []
  storage.onWrite = (key, value) => {
    writes.push({ key, value })
    return true
  }
  await sent.finish({ spentStartId: first.id })
  storage.onWrite = null
  expect(writes.map(({ key, value }) => [key, value])).toEqual([
    [startKey, null],
    [row.key, null]
  ])

  // 2. If deleting the start-id row fails, sending stays intact until the delete can persist.
  app.type('prompt', text.prompt)
  const second = await reserveLauncherStartId(row.key, 'workspace', text.prompt)
  const sentAgain = app.sendLauncherDraft(row, { ...text, note: '' })
  await sentAgain.ask()
  stopAwaitingLauncherStart(second.id)

  storage.onWrite = (key, value) => !(key === startKey && value === null)
  await sentAgain.finish({ spentStartId: second.id })
  storage.onWrite = null
  expect(saved()).toHaveProperty('sending')
  expect(store.get(startKey)).toHaveProperty('start')

  // Once storage recovers, a later finish flushes the deferred start delete before clearing sending.
  const recoveryWrites: { key: string; value: unknown }[] = []
  storage.onWrite = (key, value) => {
    recoveryWrites.push({ key, value })
    return true
  }
  await app.sendLauncherDraft(row, { prompt: '', note: '', attachments: '' }).finish({})
  storage.onWrite = null
  expect(saved()).toBeNull()
  expect(store.get(startKey)).toBeNull()
  expect(recoveryWrites.map(({ key, value }) => [key, value])).toEqual([
    [startKey, null],
    [row.key, null]
  ])

  // 3. New-workspace send (including attachment-only) whose earlier start-id delete failed does not clear sending while start id remains.
  app.type('prompt', text.prompt)
  const earlier = await reserveLauncherStartId(row.key, 'workspace', text.prompt)
  stopAwaitingLauncherStart(earlier.id)
  storage.onWrite = (key, value) => !(key === startKey && value === null)
  const newWorkspaceSend = app.sendLauncherDraft(row, {
    prompt: '',
    note: '',
    attachments: JSON.stringify([photo('/store/a.jpg')])
  })
  await newWorkspaceSend.ask()
  await newWorkspaceSend.finish({})
  storage.onWrite = null
  expect(saved()).toHaveProperty('sending')
  expect(store.get(startKey)).toHaveProperty('start')

  // Recovering via recoverCutOffSends schedules a retry while still failing, then flushes start delete before clearing sending.
  storage.onWrite = (key, value) => !(key === startKey && value === null)
  expect(app.recoverCutOffSends(row)).toBe(10_000)
  await vi.waitFor(() => {
    expect(saved()).toHaveProperty('sending')
  })
  const deferRecoveryWrites: { key: string; value: unknown }[] = []
  storage.onWrite = (key, value) => {
    deferRecoveryWrites.push({ key, value })
    return true
  }
  app.recoverCutOffSends(row)
  await vi.waitFor(() => {
    expect(store.get(startKey)).toBeNull()
    expect(saved()).not.toHaveProperty('sending')
  })
  storage.onWrite = null
  expect(app.recoverCutOffSends(row)).toBeUndefined()
  const deferStartAt = deferRecoveryWrites.findIndex((w) => w.key === startKey && w.value === null)
  const deferSendingClearedAt = deferRecoveryWrites.findIndex(
    (w) => w.key === row.key && !Object(w.value ?? {}).sending
  )
  expect(deferStartAt).toBeGreaterThanOrEqual(0)
  expect(deferSendingClearedAt).toBeGreaterThan(deferStartAt)

  // 4. releaseLauncherStartId confirms a replacement id persisted on disk, and clearLauncherStart enforces a pending delete even with sending set.
  const { releaseLauncherStartId } = await import('./launcher-start-id')
  const unrelated = app.sendLauncherDraft(row, { prompt: '', note: 'keep', attachments: '' })
  await unrelated.ask()
  app.type('prompt', text.prompt)
  const withSending = await reserveLauncherStartId(row.key, 'workspace', text.prompt)
  stopAwaitingLauncherStart(withSending.id)
  storage.onWrite = (key) => key !== startKey
  expect(await releaseLauncherStartId(row.key, withSending.id)).toBe(false)
  const replacement = await reserveLauncherStartId(row.key, 'workspace', 'replacement prompt')
  stopAwaitingLauncherStart(replacement.id)
  // Replacement failed to write to disk, so releasing the older id must still fail until disk no longer holds it.
  expect(await releaseLauncherStartId(row.key, withSending.id)).toBe(false)
  storage.onWrite = null
  expect(await releaseLauncherStartId(row.key, withSending.id)).toBe(true)
  expect(JSON.parse(String(Object(store.get(startKey)).start))).toMatchObject({
    id: replacement.id
  })
  storage.onWrite = (key, value) => !(key === startKey && value === null)
  expect(await releaseLauncherStartId(row.key, replacement.id)).toBe(false)
  const { clearLauncherStart } = await import('./launcher-start-id')
  expect(await clearLauncherStart(row.key)).toBe(false)
  storage.onWrite = null
  expect(await clearLauncherStart(row.key)).toBe(true)
  expect(store.get(startKey)).toBeNull()
  await unrelated.finish({})

  // 5. Moving a draft rolls back target and keeps the source start id if deleting source's start row fails,
  // avoiding both duplicate text on retry and lost uncertain start-id reuse on source.
  store.clear()
  const otherRow = 'other\0draft:workspaceCreate::other'
  store.set(otherRow, { prompt: 'existing' })
  const movedFrom = await launchApp()
  const movedStarts = await import('./launcher-start-id')
  movedFrom.type('prompt', text.prompt)
  await movedFrom.save()
  const third = await movedStarts.reserveLauncherStartId(row.key, 'workspace', text.prompt)
  movedStarts.stopAwaitingLauncherStart(third.id)

  storage.onWrite = (key, value) => !(key === startKey && value === null)
  expect(await movedFrom.moveLauncherDraft('host', 'other', (id) => `files on ${id}`, null)).toBe(
    false
  )
  storage.onWrite = null
  expect(saved()).toMatchObject({ prompt: text.prompt })
  expect(store.get(otherRow)).toEqual({ prompt: 'existing' })
  expect(store.get(startKey)).toHaveProperty('start')
  // Staying on source without restarting still reuses the unspent start id.
  expect(await movedStarts.reserveLauncherStartId(row.key, 'workspace', text.prompt)).toEqual({
    id: third.id,
    again: true
  })
  movedStarts.stopAwaitingLauncherStart(third.id)

  const moveWrites: { key: string; value: unknown }[] = []
  storage.onWrite = (key, value) => {
    moveWrites.push({ key, value })
    return true
  }
  expect(
    await movedFrom.moveLauncherDraft('host', 'other', (id) => `files on ${id}`, null)
  ).toEqual({ project: null })
  await movedFrom.save()
  storage.onWrite = null
  expect(store.get(otherRow)).toMatchObject({ prompt: `${text.prompt}\n\nexisting` })
  const startClearAt = moveWrites.findIndex((w) => w.key === startKey && w.value === null)
  const promptClearAt = moveWrites.findIndex((w) => w.key === row.key && w.value === null)
  expect(startClearAt).toBeGreaterThanOrEqual(0)
  expect(promptClearAt).toBeGreaterThan(startClearAt)

  // 6. Defense-in-depth: an orphaned start id (including cross-screen after start row loaded empty) is dropped on empty reopen,
  // while clearing prompt text with an unsent attachment keeps an uncertain attachment-only start id.
  store.clear()
  const reopenedEmpty = await launchApp()
  const reopenedDrafts = await import('../../drafts/durable-draft-fields')
  const reopenedStarts = await import('./launcher-start-id')
  await reopenedDrafts.loadDurableDraftFields(startKey, row.hostId)
  const { draftTextHash } = await import('../../drafts/durable-draft-rows')
  const { structuredSessionOperationId } =
    await import('../../session/native-chat/agent-session/structured-session-operation-id')
  const orphanId = structuredSessionOperationId()
  store.set(startKey, {
    start: JSON.stringify({
      id: orphanId,
      target: 'workspace',
      textHash: draftTextHash(text.prompt)
    })
  })
  reopenedStarts.forgetClearedLauncherStart(row.key)
  await reopenedStarts.flushLauncherStart(row.key)
  expect(store.get(startKey)).toBeNull()
  reopenedEmpty.type('prompt', text.prompt)
  const fresh = await reopenedStarts.reserveLauncherStartId(row.key, 'workspace', text.prompt)
  expect(fresh.again).toBe(false)
  expect(fresh.id).not.toBe(orphanId)
  reopenedStarts.stopAwaitingLauncherStart(fresh.id)

  reopenedEmpty.type('prompt', '')
  reopenedEmpty.type('attachments', JSON.stringify([photo('/store/a.jpg')]))
  const attachStart = await reopenedStarts.reserveLauncherStartId(
    row.key,
    'workspace',
    '@"/store/a.jpg"'
  )
  reopenedStarts.stopAwaitingLauncherStart(attachStart.id)
  // Empty reopen keeps an uncertain attachment-only start id, while clearing nonempty prompt text beside an attachment invalidates it.
  reopenedStarts.forgetClearedLauncherStart(row.key)
  await reopenedStarts.flushLauncherStart(row.key)
  expect(store.get(startKey)).toHaveProperty('start')
  reopenedStarts.forgetClearedLauncherStart(row.key, 'prompt')
  await reopenedStarts.flushLauncherStart(row.key)
  expect(store.get(startKey)).toBeNull()
})

it('merges a failed send with newer saved text after an unreadable row recovers', async () => {
  const { app, sent } = await sendTask()
  app.type('prompt', 'newer')
  await app.save()
  storage.readable = false
  try {
    await sent.finish({ restore: 'all' })
  } finally {
    storage.readable = true
  }
  await app.retry()
  app.recoverCutOffSends(row)
  await app.save()
  expect(saved()).toEqual({ prompt: 'fix the bug\n\nnewer', note: 'urgent' })
})

it('moves text once, keeps files on their host and preserves the destination warning', async () => {
  const app = await launchApp()
  const target = 'other\0draft:workspaceCreate::other'
  store.set(target, { prompt: 'existing', notice: 'check first', botChoice: 'old recipient' })
  app.type('prompt', 'task')
  app.type('attachments', 'files')
  await app.save()
  storage.writable = false
  try {
    expect(await app.moveLauncherDraft('host', 'other', (id) => `files on ${id}`, null)).toBe(false)
    expect(saved()).toMatchObject({ prompt: 'task', attachments: 'files' })
  } finally {
    storage.writable = true
  }
  expect(await app.moveLauncherDraft('host', 'other', (id) => `files on ${id}`, null)).toEqual({
    project: null
  })
  await app.save()
  expect(saved()).toEqual({ attachments: 'files' })
  expect(store.get(target)).not.toHaveProperty('botChoice')
  expect(store.get(target)).toMatchObject({
    prompt: 'task\n\nexisting',
    notice: 'check first\nfiles on host'
  })
})

it('keeps the destination checkout when switching without text', async () => {
  const app = await launchApp()
  const target = 'other\0draft:workspaceCreate::other'
  const existing = { prompt: 'other task', project: 'other project', runHost: 'runtime:server' }
  store.set(target, existing)
  expect(await app.moveLauncherDraft('host', 'other', (id) => `files on ${id}`, 'source')).toEqual({
    project: null
  })
  expect(store.get(target)).toEqual(existing)
})

it('restores the original checkout when a later create finishes first', async () => {
  const app = await launchApp()
  app.type('project', 'carried-project')
  app.type('prompt', text.prompt)
  const first = app.sendLauncherDraft(
    row,
    { ...text, note: '' },
    'checkout:["runtime:server","first"]'
  )
  app.type('project', 'checkout:["local","second"]')
  app.type('prompt', 'another task')
  const second = app.sendLauncherDraft(row, { ...text, prompt: 'another task', note: '' })
  await second.finish({})
  await first.finish({ restore: 'all' })
  expect(saved()).toEqual({ project: 'checkout:["runtime:server","first"]', prompt: 'fix the bug' })
})

const photo = (path: string, bytes = 1, bot = 'bot A') => ({
  name: 'Image',
  path,
  target: 'host',
  photo: { bot, bytes }
})

it('attaches only the chosen photo when the same path is also typed', () => {
  const typed = 'compare @/store/a.jpg'
  const { photos, prompt } = launcherMessage([photo('/store/a.jpg')], typed, 'host', 'bot A')
  expect([photos.paths, photos.text()]).toEqual([['/store/a.jpg'], typed])
  expect(prompt).toBe(`${typed}\n@"/store/a.jpg"`)
})

it.each(['bot B', null])('keeps a restored photo from recipient %s', async (recipient) => {
  const app = await launchApp()
  const attachments = JSON.stringify([photo('/store/a.jpg')])
  app.type('attachments', attachments)
  await app.sendLauncherDraft(row, { ...text, attachments }).finish({ restore: 'all' })
  const { readDurableDraftFields } = await import('../../drafts/durable-draft-fields')
  const files = readLauncherFiles(readDurableDraftFields(row.key).attachments ?? '')
  expect(launcherMessage(files, 'hi', 'host', recipient)).toMatchObject({
    prompt: 'hi',
    photos: { paths: [] },
    otherBotPhotos: true
  })
  expect(launcherMessage(files, 'hi', 'host', 'bot A').photos.paths).toEqual(['/store/a.jpg'])
})

// Agents refuse the whole message past either limit, or later once a chat holds many large images.
it('holds photos to what one message can carry', () => {
  const over = (count: number, bytes: number) =>
    launcherMessage(Array(count).fill(photo('/a.png', bytes)), '', 'host', 'bot A').overLimit
  const mib = 1024 * 1024
  expect([over(20, 1), over(21, 1)]).toEqual([null, 'count'])
  expect([over(16, 4 * mib), over(17, 4 * mib)]).toEqual([null, 'bytes'])

  const png = (width: number) => {
    const bytes = Buffer.from('89504e470d0a1a0a0000000d4948445200000000000000010806000000', 'hex')
    bytes.writeUInt32BE(width, 16)
    return bytes.toString('base64')
  }
  expect(sendableLauncherPhotoBytes(png(2000), [])).toBe(29)
  expect(sendableLauncherPhotoBytes(png(2001), [])).toBeNull()
  expect(sendableLauncherPhotoBytes(png(2000).slice(0, 24), [])).toBeNull()
  expect(sendableLauncherPhotoBytes(png(2000), Array(20).fill(photo('/a.png')))).toBeNull()
})

it('starts a fresh bot chat instead of losing a long message when a retry hits a deleted or used chat', async () => {
  const [{ QueryClient }, rpc, { startLauncherBotChat }, { chatPaneKey }, { triage }] =
    await Promise.all([
      import('@tanstack/react-query'),
      import('../../mobile-web-shell/test-support/bridge-host-test-fakes'),
      import('./use-launcher-bots'),
      import('#shared/agent-session/view/chat-pane-address'),
      import('../../bots/send-to-bot/task-bot.test-fixture')
    ])
  const { LOCAL_EXECUTION_HOST_ID } = await import('#shared/execution-host/execution-host')
  type RpcResponse = Awaited<ReturnType<ReturnType<typeof rpc.createFakeRpcClient>['sendRequest']>>
  const longText = 'x'.repeat(5000)
  const bot: Parameters<typeof startLauncherBotChat>[0]['bot'] = {
    key: 'bot-key',
    name: triage.name,
    bot: triage,
    hostKey: 'host\nlocal',
    executionHost: LOCAL_EXECUTION_HOST_ID,
    computer: undefined
  }
  const photos = { paths: [], text: () => longText }
  const field = (params: unknown, key: string): string | undefined =>
    typeof params === 'object' && params !== null && key in params
      ? typeof Reflect.get(params, key) === 'string'
        ? String(Reflect.get(params, key))
        : undefined
      : undefined
  const runCase = async (handler: (method: string, params: unknown) => RpcResponse) => {
    const calls: { method: string; params: unknown }[] = []
    const client = rpc.createFakeRpcClient()
    client.sendRequest = async (method, params) => {
      calls.push({ method, params })
      return handler(method, params)
    }
    const updatedIds: string[] = []
    const result = await startLauncherBotChat({
      queryClient: new QueryClient(),
      desktopClient: client,
      hostId: 'host',
      bot,
      newChatId: 'retry-id-1',
      onNewChatId: (id: string) => updatedIds.push(id),
      text: longText,
      photos
    })
    return { result, calls, updatedIds }
  }
  const emptyHistory = (sessionId: string) =>
    rpc.rpcSuccess('1', {
      ok: true,
      page: {
        sessionId,
        epoch: 'e1',
        fence: 1,
        direction: 'tail',
        items: [],
        removedItemIds: [],
        submissions: [],
        window: {
          oldest: null,
          newest: null,
          nextCursor: { epoch: 'e1', sequence: 0, sequenceIndex: 0, ordinal: 0 }
        },
        hasOlder: false,
        hasNewer: false
      }
    })
  const acceptedSend = () =>
    rpc.rpcSuccess('1', {
      ok: true,
      value: { clientMessageId: 'm1', submission: { dispatchState: 'accepted' } }
    })

  // Case 1: older host returns a deleted chat for the reused newChatId; mobile recovers with a fresh chat.
  const deleted = await runCase((method, params) => {
    if (method === 'bots.session.start') {
      return rpc.rpcSuccess('1', {
        sessionId: field(params, 'newChatId') === 'retry-id-1' ? 'deleted-chat' : 'fresh-chat'
      })
    }
    if (method === 'agentSession.history') {
      const sessionId = field(params, 'sessionId') ?? ''
      if (sessionId === 'deleted-chat') {
        return {
          id: '1',
          ok: false,
          error: {
            code: 'runtime_error',
            message: 'agent_session_identity_required',
            data: {
              refusal: {
                code: 'agent_session_identity_required',
                details: { reason: 'recordMissing' }
              }
            }
          }
        }
      }
      return emptyHistory(sessionId)
    }
    if (method === 'agentSession.send') {
      return acceptedSend()
    }
    throw new Error(`unexpected ${method}`)
  })
  expect(deleted.result).toMatchObject({
    kind: 'started',
    promptSent: true,
    thread: { paneKey: chatPaneKey('fresh-chat') }
  })
  expect(deleted.updatedIds).toHaveLength(1)
  expect(deleted.updatedIds[0]).not.toBe('retry-id-1')
  expect(deleted.calls.filter((c) => c.method === 'agentSession.send')).toHaveLength(1)
  expect(asyncValues.size).toBe(0)

  // Case 2: older host returns an already-used chat for the reused newChatId; mobile starts a fresh chat.
  const used = await runCase((method, params) => {
    if (method === 'bots.session.start') {
      return rpc.rpcSuccess('1', {
        sessionId: field(params, 'newChatId') === 'retry-id-1' ? 'used-chat' : 'clean-chat'
      })
    }
    if (method === 'agentSession.history') {
      const sessionId = field(params, 'sessionId') ?? ''
      if (sessionId === 'used-chat') {
        return rpc.rpcSuccess('1', {
          ok: true,
          page: {
            sessionId: 'used-chat',
            epoch: 'e1',
            fence: 1,
            direction: 'tail',
            items: [
              {
                itemId: 'i1',
                sequence: 1,
                sequenceIndex: 0,
                ordinal: 0,
                revision: 1,
                body: { kind: 'status', text: 'Conversation cleared' }
              }
            ],
            removedItemIds: [],
            submissions: [],
            window: {
              oldest: null,
              newest: null,
              nextCursor: { epoch: 'e1', sequence: 1, sequenceIndex: 0, ordinal: 0 }
            },
            hasOlder: true,
            hasNewer: false
          }
        })
      }
      return emptyHistory(sessionId)
    }
    if (method === 'agentSession.send') {
      return acceptedSend()
    }
    throw new Error(`unexpected ${method}`)
  })
  expect(used.result).toMatchObject({
    kind: 'started',
    promptSent: true,
    thread: { paneKey: chatPaneKey('clean-chat') }
  })
  expect(used.updatedIds).toHaveLength(1)
  expect(used.updatedIds[0]).not.toBe('retry-id-1')
  expect(used.calls.filter((c) => c.method === 'agentSession.send')).toHaveLength(1)
  expect(asyncValues.size).toBe(0)

  // Case 3: if history cannot verify the chat (or send is rejected), keep launcher text instead of seeding a draft.
  const rejected = await runCase((method) => {
    if (method === 'bots.session.start') {
      return rpc.rpcSuccess('1', { sessionId: 'gone-chat' })
    }
    if (method === 'agentSession.history') {
      return {
        id: '1',
        ok: false,
        error: { code: 'internal_error', message: 'offline' }
      }
    }
    throw new Error(`unexpected ${method}`)
  })
  expect(rejected.result).toMatchObject({ kind: 'failed', uncertain: false })
  expect(asyncValues.size).toBe(0)

  // Case 4: an unconfirmed send to a verified live chat opens that chat with the draft seeded so it isn't sent twice.
  const unconfirmed = await runCase((method, params) => {
    if (method === 'bots.session.start') {
      return rpc.rpcSuccess('1', { sessionId: 'live-chat' })
    }
    if (method === 'agentSession.history') {
      return emptyHistory(field(params, 'sessionId') ?? '')
    }
    if (method === 'agentSession.send') {
      return rpc.rpcSuccess('1', { ok: true, value: { clientMessageId: 'm1' } })
    }
    throw new Error(`unexpected ${method}`)
  })
  expect(unconfirmed.result).toMatchObject({
    kind: 'started',
    promptSent: true,
    thread: { paneKey: chatPaneKey('live-chat') }
  })
  expect(asyncValues.size).toBe(1)
})
