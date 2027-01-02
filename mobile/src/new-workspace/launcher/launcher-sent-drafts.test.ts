// Guards against losing a task whose create failed after the launcher closed, or sending it twice.
import { beforeEach, expect, it, vi } from 'vitest'
import {
  launcherMessage,
  readLauncherFiles,
  sendableLauncherPhotoBytes
} from './launcher-bot-photos'

const storage = vi.hoisted(() => ({ readable: true, writable: true }))
const store = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../../drafts/host-draft-backend', () => ({
  hostDraftBackend: (key: string) => ({
    read: async () =>
      storage.readable ? { ok: true, value: store.get(key) ?? null } : { ok: false },
    write: async (value: unknown) => {
      if (!storage.writable) {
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
