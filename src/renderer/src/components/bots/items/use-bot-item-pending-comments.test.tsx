// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botItemAskText } from '../../../../../shared/bots/bot-item-ask'
import { botItemActorName } from '../../../../../shared/bots/bot-item-actor-name'
import {
  botItemHeldAnswer,
  writeBotItemHeldAnswers
} from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import type { BotItemPendingIntent } from '../../../../../shared/bots/bot-item-pending-comments'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../native-chat/drafts/native-chat-composer-draft-store'
import { writeNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import {
  hasNativeChatStagedFiles,
  hasRestoredNativeChatDraftPaths,
  reconcileNativeChatStagedDraft,
  releaseNativeChatStagedFiles,
  stageNativeChatDraftFile
} from '../../native-chat/drafts/native-chat-draft-attachment-staging'
import { nativeChatDraftScopeSupportsStagedRemoteUploads } from '../../native-chat/drafts/native-chat-draft-scope'
import { botItemCommentDraftScope } from './bot-item-comment-draft'
import {
  botItemHeldAnswersScope,
  returnBotItemHeldAnswer,
  useBotItemHeldAnswers
} from './bot-item-held-answers'
import { useBotItemPendingComments } from './use-bot-item-pending-comments'
import { useBotItemView } from './use-bot-item-view'

const host = vi.hoisted(() => ({
  showBotItem: vi.fn(),
  commentOnBotItem: vi.fn(),
  prepareUpload: vi.fn(),
  uploadPaths: vi.fn(),
  abortUpload: vi.fn()
}))
vi.mock('./use-bot-items', () => ({
  showBotItem: host.showBotItem,
  commentOnBotItem: host.commentOnBotItem
}))
vi.mock('../../native-chat/attachments/uploads/native-chat-session-attachment-upload', () => ({
  prepareNativeChatSessionAttachmentUpload: host.prepareUpload,
  uploadNativeChatSessionAttachmentPaths: host.uploadPaths,
  abortNativeChatSessionAttachmentUpload: host.abortUpload
}))
vi.mock('../../native-chat/attachments/uploads/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: (session: {
    sessionId: string
    runtimeEnvironmentId: string | null
  }) =>
    session.runtimeEnvironmentId
      ? {
          kind: 'runtime-session' as const,
          sessionId: session.sessionId,
          environmentId: session.runtimeEnvironmentId,
          pairingRevision: 1
        }
      : { kind: 'local' as const }
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('../bot-host-capability', () => ({ botHostTakes: () => true }))
vi.mock('../bot-presentation', () => ({ botErrorMessage: (error: unknown) => String(error) }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

const NOW = 1_800_000_000_000
const bot = { id: 'agent', hostId: 'local' } as const
const AGENT = { kind: 'bot', botId: 'agent', chatId: 'chat' } as const

function askEvent(id: string, prompt: string): BotItemEvent {
  const ask = { questions: [{ prompt, options: [{ label: 'Yes' }, { label: 'No' }] }] }
  return { id, kind: 'commented', actor: AGENT, data: { text: botItemAskText(ask), ask }, at: NOW }
}

function itemAsking(uid: string, ask: BotItemEvent): BotItem {
  return {
    uid,
    number: 1,
    owner: { botId: 'agent', name: null },
    title: 'Ship it',
    description: null,
    doneMeans: null,
    status: 'needs_you',
    chat: { id: 'chat', kind: 'home', title: null },
    madeBy: null,
    question: { eventId: ask.id, text: String(ask.data.text) },
    waitingAsk: ask.id,
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: ask.id,
    othersLastEventId: ask.id,
    snoozedUntil: null,
    lastActivityAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    closedAt: null
  }
}

// Each item as its host has it now; a read returns it.
// Item uids differ per test: the views' last-read cache outlives a mount.
const items = new Map<string, { item: BotItem; events: BotItemEvent[] }>()
let readFails = false
const reads = (uid: string): number =>
  host.showBotItem.mock.calls.filter(([, read]) => read === uid).length

function hostAsks(uid: string, ask: BotItemEvent): void {
  const now = items.get(uid)
  items.set(uid, { item: itemAsking(uid, ask), events: [...(now?.events ?? []), ask] })
}

// A reply on its way: the test settles it when the host answers.
let settle: { refuse: (code: string) => void } | null = null

beforeEach(() => {
  vi.clearAllMocks()
  items.clear()
  readFails = false
  host.showBotItem.mockImplementation(
    async (_bot: unknown, uid: string, page: { after?: string }) => {
      if (readFails) {
        throw new Error('offline')
      }
      const { item, events } = items.get(uid)!
      const after = page.after ? Number(page.after.slice(1)) : -1
      return { item, events: events.filter(({ id }) => Number(id.slice(1)) >= after) }
    }
  )
  host.commentOnBotItem.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        settle = {
          refuse: (code) => reject(Object.assign(new Error(code), { code }))
        }
      })
  )
})
afterEach(cleanup)

// The item's view and its sent comments, as BotItemView holds them.
function openItem(uid: string) {
  return renderHook(() => {
    const view = useBotItemView(bot, uid)
    const pending = useBotItemPendingComments(bot, uid, view.events)
    return { view, pending }
  })
}

async function shown(
  hook: ReturnType<typeof openItem>,
  check: (view: ReturnType<typeof openItem>['result']['current']['view']) => boolean
): Promise<void> {
  await waitFor(() => expect(check(hook.result.current.view)).toBe(true))
}

// A reply to the first ask, held on its way while the item is left and opened again (its view reads
// the first ask once more); then the agent asks again, its change notice not here yet.
async function replyHeldAcrossReopen(uid: string, typedSince = '') {
  hostAsks(uid, askEvent('e2', 'Merge PR #22?'))
  const first = openItem(uid)
  await shown(first, (view) => view.eventsRead)
  act(() => first.result.current.pending.send('Yes', [], 'e2', 'e2'))
  await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1))
  first.unmount()
  const reopened = openItem(uid)
  await waitFor(() => expect(reads(uid)).toBe(2))
  await shown(reopened, (view) => view.item?.waitingAsk === 'e2')
  hostAsks(uid, askEvent('e3', 'Merge PR #22 and #23?'))
  writeNativeChatDraftCache(botItemCommentDraftScope(bot, uid), typedSince)
  return reopened
}

it('reads the later ask into the view open now when a reply sent from a closed one is refused', async () => {
  const uid = 'reopened'
  hostAsks('other', askEvent('e2', 'Ship the docs?'))
  const other = openItem('other')
  await shown(other, (view) => view.eventsRead)
  const reopened = await replyHeldAcrossReopen(uid)
  const otherReads = reads('other')
  await act(async () => settle!.refuse('item_changed'))
  await shown(reopened, (view) => view.item?.waitingAsk === 'e3')
  expect(reopened.result.current.view.events.map(({ id }) => id)).toEqual(['e2', 'e3'])
  // Not sent again: the words go back to the empty box for the owner to send.
  expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
  expect(reopened.result.current.pending.shown).toEqual([])
  expect(readNativeChatComposerDraft(botItemCommentDraftScope(bot, uid)).text).toBe('Yes')
  // Another item's view reads nothing.
  expect(reads('other')).toBe(otherReads)
})

it('keeps what the owner typed since, and still reads the later ask', async () => {
  const uid = 'typed'
  const reopened = await replyHeldAcrossReopen(uid, 'something else')
  await act(async () => settle!.refuse('item_changed'))
  await shown(reopened, (view) => view.item?.waitingAsk === 'e3')
  expect(readNativeChatComposerDraft(botItemCommentDraftScope(bot, uid)).text).toBe(
    'something else'
  )
  expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
})

it('offers Retry when the read after a refusal fails, and reads the later ask on it', async () => {
  const uid = 'read-fails'
  const reopened = await replyHeldAcrossReopen(uid)
  readFails = true
  await act(async () => settle!.refuse('item_changed'))
  await shown(reopened, (view) => view.failed)
  readFails = false
  act(() => reopened.result.current.view.retry())
  await shown(reopened, (view) => view.item?.waitingAsk === 'e3' && !view.failed)
  expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
})

it('reads the later ask in the same view, and leaves other failures to Retry', async () => {
  const uid = 'same-view'
  hostAsks(uid, askEvent('e2', 'Merge PR #22?'))
  const view = openItem(uid)
  await shown(view, (read) => read.eventsRead)
  act(() => view.result.current.pending.send('No', [], 'e2', 'e2'))
  await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1))
  const before = reads(uid)
  await act(async () => settle!.refuse('unavailable'))
  // An ordinary failure stays with Retry; nothing is read.
  await waitFor(() => expect(view.result.current.pending.shown[0]?.failed).toBe(true))
  expect(reads(uid)).toBe(before)
  act(() => view.result.current.pending.retry(view.result.current.pending.shown[0]!.event.id))
  await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(2))
  hostAsks(uid, askEvent('e3', 'Merge PR #22 and #23?'))
  await act(async () => settle!.refuse('item_changed'))
  await shown(view, (read) => read.item?.waitingAsk === 'e3')
})

it('stamps the shared viewer on optimistic pending comments so a teammate sees You instead of the owner name', async () => {
  const uid = 'shared-pending'
  const sharedBot = {
    ...bot,
    shareViewer: {
      accountId: 'acct-quinn',
      ownerName: 'Sam Rivera',
      teammates: [{ accountId: 'acct-quinn', name: 'Quinn Lee' }]
    }
  }
  hostAsks(uid, askEvent('e2', 'Ready to release?'))
  const view = renderHook(() => {
    const read = useBotItemView(sharedBot, uid)
    const pending = useBotItemPendingComments(sharedBot, uid, read.events)
    return { view: read, pending }
  })
  await waitFor(() => expect(view.result.current.view.eventsRead).toBe(true))
  act(() => view.result.current.pending.send('Yes, go ahead.', [], 'e2', 'e2'))
  const pendingEvent = view.result.current.pending.shown[0]?.event
  expect(pendingEvent?.actor).toEqual({
    kind: 'owner',
    person: { accountId: 'acct-quinn', name: 'Quinn Lee' }
  })
  const t = (_key: string, fallback: string) => fallback
  expect(botItemActorName(pendingEvent!, view.result.current.view.item!, t, sharedBot)).toBe('You')
})

it('enables staged remote uploads for bot-item-comment scopes while leaving BotGroupChat non-staged', () => {
  expect(nativeChatDraftScopeSupportsStagedRemoteUploads(botItemCommentDraftScope(bot, 'i1'))).toBe(
    true
  )
  expect(nativeChatDraftScopeSupportsStagedRemoteUploads('bot-group:room-1')).toBe(false)
})

it('rewrites staged local paths to remote host paths before posting and skips staging for local bots', async () => {
  const remoteBot = { id: 'agent', hostId: 'runtime:env-1' } as const
  const uid = 'staged-remote'
  const scopeKey = botItemCommentDraftScope(remoteBot, uid)
  const localPath = '/local/paste.png'
  const remotePath = '/remote/uploads/paste.png'
  stageNativeChatDraftFile(scopeKey, localPath)
  host.prepareUpload.mockResolvedValue({
    ok: true,
    target: {
      environmentId: 'env-1',
      sessionId: 'bot-item:staged-remote',
      expectedEnvironmentPairingRevision: 1,
      expectedEnvironmentRuntimeId: 'rt-1'
    }
  })
  host.uploadPaths.mockResolvedValue({
    uploaded: [{ sourcePath: localPath, path: remotePath }],
    failed: []
  })
  host.commentOnBotItem.mockResolvedValue({ eventId: 'e5' })

  try {
    const remoteHook = renderHook(() =>
      useBotItemPendingComments(remoteBot, uid, [], {
        sessionId: 'bot-item:staged-remote',
        runtimeEnvironmentId: 'env-1',
        worktreeId: 'wt-1'
      })
    )
    act(() => {
      remoteHook.result.current.send('Look [Image #1]', [localPath], 'e2')
      // Clearing the box draft right after send must not prune the leased file while uploading.
      reconcileNativeChatStagedDraft(scopeKey, { text: '', images: [], pastedTextFiles: {} })
    })
    expect(hasNativeChatStagedFiles(scopeKey)).toBe(true)
    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1), { timeout: 5000 })
    expect(host.commentOnBotItem).toHaveBeenCalledWith(
      remoteBot,
      uid,
      'Look [Image #1]',
      [remotePath],
      expect.any(String),
      undefined,
      false,
      undefined,
      undefined
    )
    expect(hasNativeChatStagedFiles(scopeKey)).toBe(false)

    // Local bots (runtimeEnvironmentId: null) bypass staged upload preparation entirely.
    host.uploadPaths.mockClear()
    host.commentOnBotItem.mockClear()
    const localHook = renderHook(() =>
      useBotItemPendingComments(bot, 'local-plain', [], {
        sessionId: 'bot-item:local-plain',
        runtimeEnvironmentId: null
      })
    )
    act(() => localHook.result.current.send('Plain', [], 'e2'))
    expect(localHook.result.current.shown[0]?.uploadState).toBeUndefined()
    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1), { timeout: 5000 })
    expect(host.uploadPaths).not.toHaveBeenCalled()
  } finally {
    releaseNativeChatStagedFiles(scopeKey)
  }
})

const REMOTE_BOT = { id: 'agent', hostId: 'runtime:env-1' } as const
const REMOTE_SESSION = { sessionId: 'bot-item:remote', runtimeEnvironmentId: 'env-1' } as const
function mockRemoteUploadTarget() {
  host.prepareUpload.mockResolvedValue({
    ok: true,
    target: {
      environmentId: 'env-1',
      sessionId: REMOTE_SESSION.sessionId,
      expectedEnvironmentPairingRevision: 1,
      expectedEnvironmentRuntimeId: 'rt-1'
    }
  })
}

it('uploads restored held-answer local images after reload on Send and after Restore then Send', async () => {
  const localPath = '/tmp/held-shot.png'
  const remotePath = '/remote/uploads/held-shot.png'
  const shape = {
    body: '',
    decisions: ['Spec?', 'Ship?'].map((question) => ({ question, replies: [] }))
  }
  const answer = botItemHeldAnswer('See [Image #1]', [localPath])
  const prevApi: unknown = Reflect.get(window, 'api')
  Reflect.set(window, 'api', { fs: { stat: vi.fn().mockResolvedValue({ isDirectory: false }) } })
  mockRemoteUploadTarget()
  host.uploadPaths.mockResolvedValue({
    uploaded: [{ sourcePath: localPath, path: remotePath }],
    failed: []
  })
  host.commentOnBotItem.mockResolvedValue({ eventId: 'e10' })

  const scopes: string[] = []
  try {
    for (const restoreFirst of [false, true]) {
      host.uploadPaths.mockClear()
      host.commentOnBotItem.mockClear()
      const uid = restoreFirst ? 'reloaded-held-restore' : 'reloaded-held-direct'
      const scope = botItemCommentDraftScope(REMOTE_BOT, uid)
      const heldScope = botItemHeldAnswersScope(REMOTE_BOT, uid, 'e2')
      scopes.push(scope)
      updateNativeChatComposerDraft(
        heldScope,
        { text: writeBotItemHeldAnswers(shape, [answer, null]) },
        'immediate'
      )
      releaseNativeChatStagedFiles(scope)
      const hook = renderHook(() => ({
        held: useBotItemHeldAnswers(heldScope, shape, scope),
        pending: useBotItemPendingComments(REMOTE_BOT, uid, [], REMOTE_SESSION)
      }))
      if (restoreFirst) {
        expect(returnBotItemHeldAnswer(scope, answer)).toBe(true)
        act(() => hook.result.current.held.hold([null, null]))
      }
      expect(hasRestoredNativeChatDraftPaths(scope)).toBe(true)
      const text = restoreFirst ? 'See [Image #1]' : 'Spec? → See [Image #1]\nShip? → Yes'
      act(() => hook.result.current.pending.send(text, [localPath], 'e2'))
      await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1), { timeout: 5000 })
      expect(host.uploadPaths).toHaveBeenCalledWith(
        [localPath],
        expect.objectContaining({ environmentId: 'env-1' }),
        expect.any(String)
      )
      expect(host.commentOnBotItem).toHaveBeenCalledWith(
        REMOTE_BOT,
        uid,
        text,
        [remotePath],
        expect.any(String),
        undefined,
        false,
        undefined,
        undefined
      )
    }
  } finally {
    scopes.forEach(releaseNativeChatStagedFiles)
    Reflect.set(window, 'api', prevApi)
  }
})

it('returns uploaded remote document paths to the composer on item_changed for single and multi-question replies', async () => {
  mockRemoteUploadTarget()
  host.uploadPaths.mockImplementation(async (paths: string[]) => ({
    uploaded: paths.map((sourcePath) => ({
      sourcePath,
      path: sourcePath.replace('/local/', '/remote/')
    })),
    failed: []
  }))
  host.commentOnBotItem.mockRejectedValue(
    Object.assign(new Error('new question'), { code: 'item_changed' })
  )

  const singleUid = 'item-changed-single-doc'
  const singleScope = botItemCommentDraftScope(REMOTE_BOT, singleUid)
  const multiUid = 'item-changed-multi-doc'
  const multiScope = botItemCommentDraftScope(REMOTE_BOT, multiUid)
  stageNativeChatDraftFile(singleScope, '/local/spec.md')
  try {
    const singleHook = renderHook(() =>
      useBotItemPendingComments(REMOTE_BOT, singleUid, [], REMOTE_SESSION)
    )
    act(() => {
      singleHook.result.current.send('Check @/local/spec.md', [], 'e2', 'e2')
      reconcileNativeChatStagedDraft(singleScope, { text: '', images: [], pastedTextFiles: {} })
    })
    await waitFor(() =>
      expect(readNativeChatComposerDraft(singleScope).text).toBe('Check @/remote/spec.md')
    )
    expect(hasNativeChatStagedFiles(singleScope)).toBe(false)

    const shape = {
      body: '',
      decisions: ['Spec?', 'Notes?'].map((question) => ({ question, replies: [] }))
    }
    writeNativeChatDraftCache(
      botItemHeldAnswersScope(REMOTE_BOT, multiUid, 'e2'),
      writeBotItemHeldAnswers(shape, [botItemHeldAnswer('See @/local/a.md'), null])
    )
    stageNativeChatDraftFile(multiScope, '/local/a.md')
    stageNativeChatDraftFile(multiScope, '/local/b.md')
    const intent: BotItemPendingIntent = {
      askId: 'e2',
      shape,
      answers: ['See @/local/a.md', 'See @/local/b.md']
    }
    const multiHook = renderHook(() =>
      useBotItemPendingComments(REMOTE_BOT, multiUid, [], REMOTE_SESSION)
    )
    act(() => {
      multiHook.result.current.send(
        'Spec? → See @/local/a.md\nNotes? → See @/local/b.md',
        [],
        'e2',
        'e2',
        false,
        [],
        [],
        intent
      )
      reconcileNativeChatStagedDraft(multiScope, { text: '', images: [], pastedTextFiles: {} })
    })
    await waitFor(() =>
      expect(readNativeChatComposerDraft(multiScope).text).toBe('See @/remote/b.md')
    )
  } finally {
    releaseNativeChatStagedFiles(singleScope)
    releaseNativeChatStagedFiles(multiScope)
  }
})
