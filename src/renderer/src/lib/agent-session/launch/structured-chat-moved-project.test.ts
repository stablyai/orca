import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import {
  checkChatDraftMoveSettled,
  installNativeChatComposerDraftBroadcast,
  isChatDraftMoveSettled,
  nativeChatComposerDraftWriteSettled,
  nativeChatComposerDraftWritesSettled
} from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { nativeChatComposerDraftsLoaded } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests,
  type NativeChatComposerTargetSelection
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { captureNativeChatStagedInput } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { nativeChatPastedTextToken } from '@/store/native-chat/drafts/native-chat-pasted-text-reference'
import { projectNativeChatPastedText } from '@/components/native-chat/paste/native-chat-composer-pasted-text-references'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { moveChatDraft, openMovedProjectChat } from './structured-chat-moved-project'
import {
  deleteStructuredAgentLaunchRecord,
  writeStructuredAgentLaunchRecord
} from './structured-agent-session-launch-persistence'

const { call } = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: call
}))
vi.mock(
  '@/runtime/native-chat/host-capabilities/structured-chat-host-permission',
  async (load) => ({
    ...(await load<object>()),
    readStructuredChatHostPermissionVerdict: async () => ({ kind: 'allowed' })
  })
)

const { upload } = vi.hoisted(() => ({ upload: vi.fn() }))
vi.mock('@/store/native-chat/attachments/native-chat-session-attachment-upload', () => ({
  prepareNativeChatSessionAttachmentUpload: async () => ({
    ok: true,
    target: { environmentId: 'wsl:qarun' }
  }),
  uploadNativeChatSessionAttachmentPaths: upload
}))

const HOST = 'runtime:wsl%3Aqarun'
const KEY = 'folder:f1'
const OLD_DRAFT = structuredAgentSessionDraftScopeKey('old-chat')
const initial = useAppStore.getState()
const open = () =>
  openMovedProjectChat({ workspaceKey: KEY, hostId: HOST, agent: 'claude', sessionId: 'old-chat' })
const newChats = () => useAppStore.getState().unifiedTabsByWorktree[KEY] ?? []
const draftOf = (sessionId: string) =>
  readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(sessionId)).text

const showNewChat = () =>
  useAppStore.setState({
    unifiedTabsByWorktree: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the address of the chat's tab is read.
      [KEY]: [
        { contentType: 'agent-session', entityId: 'new', worktreeId: KEY, executionHostId: HOST }
      ] as never
    }
  })

beforeEach(() => {
  replaceRuntimeEnvironmentRevisions([{ id: 'wsl:qarun', createdAt: 1, pairingRevision: 1 }])
  useAppStore.setState({
    ...initial,
    folderWorkspaces: [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the owner fields are read.
      { id: 'f1', projectGroupId: 'g', folderPath: '/home/u/fw', executionHostId: HOST } as never
    ]
  })
  updateNativeChatComposerDraft(
    OLD_DRAFT,
    {
      text: 'typed text',
      owner: { workspaceId: KEY, executionHostId: 'local' }
    },
    'immediate'
  )
})

afterEach(() => {
  deleteStructuredAgentLaunchRecord('old-chat')
  call.mockReset()
  vi.unstubAllGlobals()
})

it('starts the saved copy on the WSL host after the project move reloads the window', async () => {
  writeStructuredAgentLaunchRecord({
    sessionId: 'old-chat',
    executionHostId: 'local',
    agent: 'claude',
    agentCopy: 'claude.work',
    lifecycle: 'failed',
    clientOperationId: 'old-operation',
    payloadFingerprint: 'old-fingerprint',
    expectedRuntimeFence: null
  })
  call.mockImplementation(async (_target, method) =>
    method === 'agentSession.createSupport'
      ? { supported: true }
      : {
          ok: true,
          value: { sessionId: newChats()[0]!.entityId, fence: 1, page: { submissions: [] } }
        }
  )
  await open()
  const create = call.mock.calls.find(([, method]) => method === 'agentSession.create')
  expect(create?.[2]).toMatchObject({ agent: 'claude', agentCopy: 'claude.work' })
})

it('keeps the typed text in the old chat until the host has started the new one', async () => {
  let started = (): void => {}
  const gate = new Promise<void>((resolve) => {
    started = resolve
  })
  call.mockImplementation(async (_target, method) => {
    if (method === 'agentSession.createSupport') {
      return { supported: true }
    }
    await gate
    return {
      ok: true,
      value: { sessionId: newChats()[0]!.entityId, fence: 1, page: { submissions: [] } }
    }
  })
  const opened = open()
  await open()
  expect(newChats()).toHaveLength(1)
  expect(draftOf('old-chat')).toBe('typed text')
  started()
  await opened
  expect(draftOf('old-chat')).toBe('')
  expect(draftOf(newChats()[0]!.entityId)).toBe('typed text')
})

it("uploads the moved draft's image, text file and long paste when the new chat sends them", async () => {
  const image = 'C:\\Users\\dev\\shot.png'
  const file = 'C:\\Users\\dev\\notes.txt'
  const pasted = 'C:\\Users\\dev\\paste.txt'
  const pasteId = '0b8f7a52-6d0e-4c1f-9a57-3f1f6f0c2d11'
  const text = `read @${file} and ${nativeChatPastedTextToken(pasteId)} and @C:\\Users\\dev\\folder`
  vi.stubGlobal('window', {
    api: {
      fs: {
        stat: async ({ filePath }: { filePath: string }) => ({
          isDirectory: filePath.endsWith('folder')
        })
      }
    }
  })
  updateNativeChatComposerDraft(
    OLD_DRAFT,
    { text, images: [{ id: 'i', path: image }], pastedTextFiles: { [pasteId]: pasted } },
    'immediate'
  )
  upload.mockImplementation(async ([sourcePath]: string[]) => ({
    uploaded: [{ sourcePath, path: `/up/${sourcePath!.split('\\').at(-1)}` }],
    failed: []
  }))
  call.mockImplementation(async (_target, method) =>
    method === 'agentSession.createSupport'
      ? { supported: true }
      : {
          ok: true,
          value: { sessionId: newChats()[0]!.entityId, fence: 1, page: { submissions: [] } }
        }
  )
  await open()
  const sessionId = newChats()[0]!.entityId
  const scope = structuredAgentSessionDraftScopeKey(sessionId)
  const draft = readNativeChatComposerDraft(scope)
  const input = {
    text: projectNativeChatPastedText(draft.text, draft.pastedTextFiles),
    attachments: draft.images
  }
  const sent = await captureNativeChatStagedInput(scope, input).prepare(input, {
    sessionId,
    runtimeEnvironmentId: 'wsl:qarun'
  })
  expect(sent.attachments?.map(({ path }) => path)).toEqual(['/up/shot.png'])
  expect(sent.text).toContain('/up/notes.txt')
  expect(sent.text).toContain('/up/paste.txt')
  expect(sent.text).toContain('@C:\\Users\\dev\\folder')
})

it('keeps the typed text in the old chat when the host refuses the new one', async () => {
  call.mockResolvedValue({ supported: false })
  await open()
  expect(draftOf('old-chat')).toBe('typed text')
})

it('keeps the typed text in the old chat when the host cannot be reached', async () => {
  call.mockRejectedValue(new Error('unreachable'))
  await open()
  expect(draftOf('old-chat')).toBe('typed text')
})

it('moves a draft that is still being read, beside what was typed in the new chat', async () => {
  clearNativeChatComposerDraftsForTests()
  const disk = createMemoryNativeChatComposerDraftStorage()
  const image = { id: 'i', path: '/pictures/shot.png' }
  disk.drafts.set(OLD_DRAFT, { text: 'typed text', images: [image], savedAt: 1 })
  const reading = Promise.withResolvers<Map<string, unknown>>()
  disk.loadAll = () => reading.promise
  // Only the write that saves it in the new chat may remove it here.
  disk.remove = () => Promise.reject(new Error('interrupted'))
  setNativeChatComposerDraftStorageForTests(disk)
  showNewChat()
  const moved = moveChatDraft(
    { sessionId: 'new', worktreeId: KEY, executionHostId: HOST },
    'old-chat'
  )
  const scope = structuredAgentSessionDraftScopeKey('new')
  updateNativeChatComposerDraft(scope, { text: 'already here' }, 'immediate')
  await new Promise((resolve) => setTimeout(resolve))
  reading.resolve(new Map(disk.drafts))
  await moved
  await nativeChatComposerDraftWritesSettled()
  expect([...disk.drafts.keys()]).toEqual([scope])
  expect(disk.drafts.get(scope)).toMatchObject({
    text: 'already here\n\ntyped text',
    images: [image]
  })
})

it('keeps what is typed in the old chat after its draft moved away', async () => {
  clearNativeChatComposerDraftsForTests()
  const disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
  updateNativeChatComposerDraft(OLD_DRAFT, { text: 'typed text' }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  showNewChat()
  const confirmed = Promise.withResolvers<void>()
  const { update } = disk
  disk.update = (...args) => {
    disk.update = update
    return update(...args).then(() => confirmed.promise)
  }
  await moveChatDraft({ sessionId: 'new', worktreeId: KEY, executionHostId: HOST }, 'old-chat')
  const scope = structuredAgentSessionDraftScopeKey('new')
  expect([...disk.drafts.keys()]).toEqual([scope])
  // Another window writes to the old chat, and this one goes on typing, before the move is confirmed.
  disk.drafts.set(OLD_DRAFT, { text: 'typed later', images: [], savedAt: 2 })
  updateNativeChatComposerDraft(scope, { text: 'typed text and more' }, 'immediate')
  confirmed.resolve()
  await nativeChatComposerDraftWritesSettled()
  expect(disk.drafts.get(OLD_DRAFT)?.text).toBe('typed later')
  expect(disk.drafts.get(scope)?.text).toBe('typed text and more')
})

/** Moves a saved draft on a disk that finishes or refuses one write at a time, as `steps` say. */
async function moveInOrder(
  steps: readonly ('write' | 'refuse' | 'more' | 'edit')[],
  sameTime = false
) {
  clearNativeChatComposerDraftsForTests()
  const disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
  updateNativeChatComposerDraft(OLD_DRAFT, { text: 'typed text' }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  // Each window has its own clock.
  const savedAt = sameTime ? disk.drafts.get(OLD_DRAFT)!.savedAt : 2
  const { update, write, remove } = disk
  const queue: ((refused: boolean) => void)[] = []
  const queued = (run: () => Promise<void>) =>
    new Promise<void>((resolve, reject) => {
      queue.push((refused) => (refused ? reject(new Error('refused')) : void run().then(resolve)))
    })
  disk.update = (...args) => queued(() => update(...args))
  disk.write = (...args) => queued(() => write(...args))
  disk.remove = (...args) => queued(() => remove(...args))
  const settle = async (refused: boolean) => {
    queue.shift()?.(refused)
    await new Promise((resolve) => setTimeout(resolve))
  }
  await moveChatDraft({ sessionId: 'new', worktreeId: KEY, executionHostId: HOST }, 'old-chat')
  const scope = structuredAgentSessionDraftScopeKey('new')
  for (const step of steps) {
    if (step === 'more') {
      updateNativeChatComposerDraft(scope, { text: 'typed text and more' }, 'immediate')
    } else if (step === 'edit') {
      disk.drafts.set(OLD_DRAFT, { text: 'typed later', images: [], savedAt })
    } else {
      await settle(step === 'refuse')
    }
  }
  // Whatever was refused is tried again.
  for (const retried of [scope, OLD_DRAFT]) {
    const saved = nativeChatComposerDraftWriteSettled(retried)
    while (queue.length) {
      await settle(false)
    }
    await saved
  }
  return [disk.drafts.get(OLD_DRAFT)?.text, disk.drafts.get(scope)?.text, draftOf('old-chat')]
}

it('keeps a later edit in the old chat when the first save is refused and the second is not', async () => {
  showNewChat()
  expect(await moveInOrder(['more', 'edit', 'refuse', 'write'])).toEqual([
    'typed later',
    'typed text and more',
    'typed later'
  ])
})

it('keeps a later edit in the old chat in every order of two saves, a refusal and that edit', async () => {
  showNewChat()
  const orders = <T>(items: readonly T[]): T[][] =>
    items.length
      ? items.flatMap((item, i) => orders(items.toSpliced(i, 1)).map((rest) => [item, ...rest]))
      : [[]]
  const lost: string[] = []
  for (const order of orders(['write', 'refuse', 'more', 'edit'] as const)) {
    for (const sameTime of [false, true]) {
      const [old, moved, shown] = await moveInOrder(order, sameTime)
      if (old !== 'typed later' || moved !== 'typed text and more' || shown !== 'typed later') {
        lost.push(`${order.join(', ')}, same time ${sameTime}: ${old} | ${moved} | ${shown}`)
      }
    }
  }
  expect(lost).toEqual([])
})

it('keeps a concurrent next-agent pick with the same timestamp on atomic retirement and late cleanup', async () => {
  showNewChat()
  const cases: readonly {
    name: string
    text: string
    initial?: NativeChatComposerTargetSelection
    competing: NativeChatComposerTargetSelection
  }[] = [
    {
      name: 'prior pick changed to another agent',
      text: 'typed text',
      initial: { agent: 'claude' },
      competing: { agent: 'codex' }
    },
    {
      name: 'empty-text pick changed to another agent',
      text: '',
      initial: { agent: 'claude' },
      competing: { agent: 'codex' }
    },
    {
      name: 'prior pick changed options only',
      text: 'typed text',
      initial: {
        agent: 'claude',
        options: { model: 'sonnet' },
        pickedOnHost: 'local'
      },
      competing: {
        agent: 'claude',
        options: { model: 'opus' },
        pickedOnHost: 'local'
      }
    },
    {
      name: 'prior pick changed host only',
      text: 'typed text',
      initial: {
        agent: 'claude',
        options: { model: 'sonnet' },
        pickedOnHost: 'local'
      },
      competing: {
        agent: 'claude',
        options: { model: 'sonnet' },
        pickedOnHost: HOST
      }
    },
    {
      name: 'no prior pick and concurrent pick added',
      text: 'typed text',
      initial: undefined,
      competing: {
        agent: 'codex',
        options: { model: 'gpt-5' },
        pickedOnHost: HOST
      }
    }
  ]

  for (const { name, text, initial, competing } of cases) {
    for (const phase of ['atomic', 'late'] as const) {
      clearNativeChatComposerDraftsForTests()
      const disk = createMemoryNativeChatComposerDraftStorage()
      setNativeChatComposerDraftStorageForTests(disk)
      updateNativeChatComposerDraft(
        OLD_DRAFT,
        { text, ...(initial ? { targetSelection: initial } : {}) },
        'immediate'
      )
      await nativeChatComposerDraftWritesSettled()
      const savedAt = disk.drafts.get(OLD_DRAFT)!.savedAt
      const { update, write, remove } = disk
      const queue: ((refused: boolean) => void)[] = []
      const queued = (run: () => Promise<void>) =>
        new Promise<void>((resolve, reject) => {
          queue.push((refused) =>
            refused ? reject(new Error('refused')) : void run().then(resolve)
          )
        })
      disk.update = (...args) => queued(() => update(...args))
      disk.write = (...args) => queued(() => write(...args))
      disk.remove = (...args) => queued(() => remove(...args))
      const settle = async (refused: boolean) => {
        queue.shift()?.(refused)
        await new Promise((resolve) => setTimeout(resolve))
      }

      await moveChatDraft({ sessionId: 'new', worktreeId: KEY, executionHostId: HOST }, 'old-chat')
      const scope = structuredAgentSessionDraftScopeKey('new')
      updateNativeChatComposerDraft(scope, { text: 'typed text and more' }, 'immediate')

      const competingDraft = {
        text,
        images: [],
        targetSelection: competing,
        savedAt
      }
      if (phase === 'atomic') {
        disk.drafts.set(OLD_DRAFT, competingDraft)
      } else {
        // First destination write settles and queues late cleanup of OLD_DRAFT; competing pick lands before cleanup runs.
        await settle(false)
        disk.drafts.set(OLD_DRAFT, competingDraft)
      }

      for (const retried of [scope, OLD_DRAFT]) {
        const saved = nativeChatComposerDraftWriteSettled(retried)
        while (queue.length) {
          await settle(false)
        }
        await saved
      }

      expect(disk.drafts.get(OLD_DRAFT), `${name} (${phase})`).toEqual(competingDraft)
      expect(disk.drafts.get(scope)?.text, `${name} (${phase})`).toBe('typed text and more')
    }
  }

  // Control: an equal selection value (distinct object and option key order) still retires cleanly.
  clearNativeChatComposerDraftsForTests()
  const disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
  updateNativeChatComposerDraft(
    OLD_DRAFT,
    {
      text: 'typed text',
      targetSelection: {
        agent: 'claude',
        options: { model: 'sonnet', effort: 'high' },
        pickedOnHost: 'local'
      }
    },
    'immediate'
  )
  await nativeChatComposerDraftWritesSettled()
  const savedAt = disk.drafts.get(OLD_DRAFT)!.savedAt
  disk.drafts.set(OLD_DRAFT, {
    text: 'typed text',
    images: [],
    targetSelection: {
      agent: 'claude',
      options: { effort: 'high', model: 'sonnet' },
      pickedOnHost: 'local'
    },
    savedAt
  })
  await moveChatDraft({ sessionId: 'new', worktreeId: KEY, executionHostId: HOST }, 'old-chat')
  await nativeChatComposerDraftWritesSettled()
  expect(disk.drafts.has(OLD_DRAFT)).toBe(false)
})

it('does not consume a spared competing source draft on repeated destination mounts or reload', async () => {
  clearNativeChatComposerDraftsForTests()
  const disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
  const initialSelection: NativeChatComposerTargetSelection = {
    agent: 'codex',
    options: { model: 'gpt-6.3-astra', effort: 'low' },
    modelLabel: 'GPT-6.3-Astra',
    pickedOnHost: 'local',
    pickedFromAgent: 'claude'
  }
  updateNativeChatComposerDraft(
    OLD_DRAFT,
    {
      text: 'Basket 23641',
      targetSelection: initialSelection,
      owner: { workspaceId: KEY, executionHostId: 'local' }
    },
    'immediate'
  )
  await nativeChatComposerDraftWritesSettled()
  const competing = {
    text: 'Basket 23641',
    images: [],
    savedAt: disk.drafts.get(OLD_DRAFT)!.savedAt,
    owner: { workspaceId: KEY, executionHostId: 'local' as const },
    targetSelection: { ...initialSelection, options: { model: 'gpt-6.3-astra', effort: 'high' } }
  }
  // A second IndexedDB connection edits only effort with the same savedAt before the initial move writes.
  disk.drafts.set(OLD_DRAFT, competing)

  const destination = { sessionId: 'new', worktreeId: KEY, executionHostId: HOST } as const
  const newScope = structuredAgentSessionDraftScopeKey('new')
  const check = async () => {
    showNewChat()
    await moveChatDraft(destination, 'old-chat')
    await nativeChatComposerDraftWritesSettled()
    expect(disk.drafts.get(OLD_DRAFT)).toEqual(competing)
    expect(disk.drafts.get(newScope)?.text).toBe('Basket 23641')
    expect(disk.drafts.get(newScope)?.targetSelection).toBeUndefined()
  }
  await check()
  // Repeated visible mount in the same session must not consume the spared source draft.
  await check()
  // Simulate renderer reload with the same IndexedDB storage and destination visible mount.
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(disk)
  await check()
})

it('does not append a spared source draft into destination from an already-open second window', async () => {
  clearNativeChatComposerDraftsForTests()
  const disk = createMemoryNativeChatComposerDraftStorage()
  setNativeChatComposerDraftStorageForTests(disk)
  const destination = { sessionId: 'new', worktreeId: KEY, executionHostId: HOST } as const
  const newScope = structuredAgentSessionDraftScopeKey('new')
  const settle = async (from = 'old-chat') => {
    await moveChatDraft(destination, from)
    await nativeChatComposerDraftWritesSettled()
  }
  const diskPair = () => [disk.drafts.get(OLD_DRAFT)?.text, disk.drafts.get(newScope)?.text]

  // Window A has unsent "first"; before A moves, already-open Window B saves "competing" on source.
  disk.drafts.set(OLD_DRAFT, { text: 'first', images: [], savedAt: 10 })
  installNativeChatComposerDraftBroadcast()
  await nativeChatComposerDraftsLoaded()
  const broadcasts: unknown[] = []
  const peer = new BroadcastChannel('orca-native-chat-composer-drafts')
  peer.onmessage = (event) => broadcasts.push(event.data)
  try {
    disk.drafts.set(OLD_DRAFT, { text: 'competing', images: [], savedAt: 11 })
    showNewChat()
    await settle()
    await vi.waitFor(() => expect(broadcasts.length).toBeGreaterThan(0))
  } finally {
    peer.close()
  }
  expect(diskPair()).toEqual(['competing', 'first'])
  const reload = async (keys: readonly string[]) => {
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(disk)
    const { loadAll } = disk
    disk.loadAll = async () => new Map(keys.map((k) => [k, disk.drafts.get(k)]))
    await nativeChatComposerDraftsLoaded()
    disk.loadAll = loadAll
    showNewChat()
  }

  // Already-open Window B (missed broadcast receipt) spares source and keeps destination "first".
  await reload([OLD_DRAFT, newScope])
  await settle()
  expect(diskPair()).toEqual(['competing', 'first'])
  expect([draftOf('old-chat'), draftOf('new')]).toEqual(['competing', 'first'])
  expect(isChatDraftMoveSettled(OLD_DRAFT, newScope)).toBe(true)

  // Genuine destination edits in Window B stay separate from source.
  updateNativeChatComposerDraft(newScope, { text: 'first and genuine' }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  expect(diskPair()).toEqual(['competing', 'first and genuine'])

  // Broadcast marks the move settled immediately in another already-open window.
  disk.drafts.set(newScope, { text: 'first', images: [{ id: 'a', path: '/a.png' }], savedAt: 12 })
  await reload([OLD_DRAFT])
  const sender = new BroadcastChannel('orca-native-chat-composer-drafts')
  try {
    broadcasts.forEach((m) => sender.postMessage(m))
    await vi.waitFor(() => expect(isChatDraftMoveSettled(OLD_DRAFT, newScope)).toBe(true))
  } finally {
    sender.close()
  }
  await settle()
  expect(diskPair()).toEqual(['competing', 'first'])

  // Dirty local edit before move preserves committed destination, its images, and the local edit.
  const imgB = { id: 'b', path: '/b.png' }
  await reload([OLD_DRAFT])
  updateNativeChatComposerDraft(newScope, { text: 'local edit', images: [imgB] }, 'deferred')
  await settle()
  expect(disk.drafts.get(OLD_DRAFT)?.text).toBe('competing')
  expect(disk.drafts.get(newScope)).toMatchObject({
    text: 'first\n\nlocal edit',
    images: [{ id: 'a', path: '/a.png' }, imgB]
  })
  expect(draftOf('new')).toBe('first\n\nlocal edit')

  // Pending move edited before settlement drops provisional span even when user text repeats it.
  const { update } = disk
  const queueWrites = () => {
    const queue: (() => Promise<void>)[] = []
    disk.update = (...a) => new Promise((r) => queue.push(async () => r(await update(...a))))
    return {
      queue,
      flush: async () => {
        for (const commit of queue) {
          await commit()
          await new Promise((r) => setImmediate(r))
        }
      }
    }
  }
  for (const [srcText, suffix, later, kept, at] of [
    ['competing', ' + genuine', '', '+ genuine', 20],
    ['yes', ' check yesterday', '', 'check yesterday', 20],
    ['competing', ' + edit', ' + later', '+ edit + later', 4_000_000_000_000]
  ] as const) {
    disk.update = update
    disk.drafts.set(OLD_DRAFT, { text: srcText, images: [], savedAt: 19 })
    disk.drafts.set(newScope, { text: 'first', images: [], savedAt: at })
    await reload([OLD_DRAFT])
    const q = queueWrites()
    const pending = moveChatDraft(destination, 'old-chat')
    await vi.waitFor(() => expect(q.queue).toHaveLength(1))
    updateNativeChatComposerDraft(newScope, { text: `${draftOf('new')}${suffix}` }, 'immediate')
    if (later) {
      updateNativeChatComposerDraft(newScope, { text: `${draftOf('new')}${later}` }, 'deferred')
    }
    await q.flush()
    await pending
    disk.update = update
    await nativeChatComposerDraftWriteSettled(newScope)
    expect(diskPair()).toEqual([srcText, `first\n\n${kept}`])
    expect([draftOf('old-chat'), draftOf('new')]).toEqual([srcText, `first\n\n${kept}`])
  }

  // Partial-receipt pending moves keep committed destination text when a second source also moves in.
  const otherScope = structuredAgentSessionDraftScopeKey('other-copy')
  disk.update = update
  disk.drafts.set(OLD_DRAFT, { text: 'competing', images: [], savedAt: 25 })
  disk.drafts.set(otherScope, { text: 'additional', images: [], savedAt: 26 })
  disk.drafts.set(newScope, { text: 'first', images: [], savedAt: 27 })
  await reload([OLD_DRAFT, otherScope])
  const partialQ = queueWrites()
  const firstPending = moveChatDraft(destination, 'old-chat')
  await vi.waitFor(() => expect(partialQ.queue).toHaveLength(1))
  const secondPending = moveChatDraft(destination, 'other-copy')
  await vi.waitFor(() => expect(partialQ.queue).toHaveLength(2))
  await partialQ.flush()
  await Promise.all([firstPending, secondPending])
  await nativeChatComposerDraftWritesSettled()
  expect(diskPair()).toEqual(['competing', 'first\n\nadditional'])
  expect(disk.drafts.has(otherScope)).toBe(false)
  expect([draftOf('old-chat'), draftOf('new')]).toEqual(['competing', 'first\n\nadditional'])

  // Explicit user placeholder reattachment before settlement replaces the stored placeholder in disk and memory.
  const placeholder = { id: 'photo', path: '', unavailableName: 'basket.png' }
  const reattached = { id: 'photo', path: '/fixture/basket.png' }
  disk.update = update
  disk.drafts.set(OLD_DRAFT, { text: 'first', images: [placeholder], savedAt: 28 })
  disk.drafts.set(newScope, { text: 'first', images: [placeholder], savedAt: 29 })
  await reload([OLD_DRAFT])
  const imageQ = queueWrites()
  const imgPending = moveChatDraft(destination, 'old-chat')
  await vi.waitFor(() => expect(imageQ.queue).toHaveLength(1))
  appendToNativeChatComposerDraft(newScope, {
    fromUser: true,
    images: [{ id: 'fresh', path: '/fixture/basket.png' }]
  })
  await imageQ.flush()
  await imgPending
  await nativeChatComposerDraftWritesSettled()
  expect(disk.drafts.get(newScope)?.images).toEqual([reattached])
  expect(readNativeChatComposerDraft(newScope).images).toEqual([reattached])

  // Failed settlement read during broadcast does not wipe an in-memory destination draft.
  disk.update = async () => {
    const ch = new BroadcastChannel('orca-native-chat-composer-drafts')
    ch.postMessage({ scopeKey: newScope, settled: [`chat-move-old-chat:${newScope}`] })
    await vi.waitFor(() => expect(isChatDraftMoveSettled(OLD_DRAFT, newScope)).toBe(true))
    ch.close()
    throw new Error('read failed')
  }
  await reload([OLD_DRAFT])
  updateNativeChatComposerDraft(newScope, { text: 'keep me' }, 'immediate')
  await nativeChatComposerDraftWritesSettled()
  expect(await checkChatDraftMoveSettled(OLD_DRAFT, newScope)).toBe(true)
  expect(draftOf('new')).toBe('keep me')

  // Aborted settled-move write does not pin a stale base and reconciles with newer destination edits on retry.
  disk.update = update
  disk.drafts.set(OLD_DRAFT, { text: 'competing', images: [], savedAt: 30 })
  disk.drafts.set(newScope, { text: 'first', images: [], savedAt: 31 })
  await reload([OLD_DRAFT])
  updateNativeChatComposerDraft(newScope, { text: 'my own destination edit' }, 'deferred')
  disk.update = async (k, apply, retire, receipts) => {
    await update(k, (...a) => (apply(...a), undefined), retire, receipts)
    throw new DOMException('aborted', 'AbortError')
  }
  await settle()
  disk.update = update
  await disk.write(newScope, { text: 'first + newer from A', images: [], savedAt: 32 })
  expect(await nativeChatComposerDraftWriteSettled(newScope)).toBe(true)
  expect(diskPair()).toEqual(['competing', 'first + newer from A\n\nmy own destination edit'])
  expect(draftOf('new')).toBe('first + newer from A\n\nmy own destination edit')
})
