// @vitest-environment happy-dom
import { useSyncExternalStore } from 'react'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botItemAskText, botItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import { botItemActorName } from '../../../../../shared/bots/bot-item-actor-name'
import {
  botItemHeldAnswer,
  writeBotItemHeldAnswers
} from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../native-chat/drafts/native-chat-composer-draft-store'
import { hydrateNativeChatComposerDrafts } from '../../native-chat/drafts/native-chat-composer-draft-load'
import { nativeChatComposerDraftStorage } from '../../native-chat/drafts/native-chat-composer-draft-storage'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '../../native-chat/drafts/native-chat-draft-views'
import {
  hasNativeChatStagedFiles,
  hasRestoredNativeChatDraftPaths,
  reconcileNativeChatStagedDraft,
  releaseNativeChatStagedFiles,
  stageNativeChatDraftFile
} from '../../native-chat/drafts/native-chat-draft-attachment-staging'
import { nativeChatDraftScopeSupportsStagedRemoteUploads } from '../../native-chat/drafts/native-chat-draft-scope'
import { botItemCommentDraftScope, botItemDraftRecovery } from './bot-item-comment-draft'
import {
  botItemHeldAnswersScope,
  returnBotItemHeldAnswer,
  useBotItemHeldAnswers
} from './bot-item-held-answers'
import {
  botItemOtherDraftsScope,
  readBotItemOtherDrafts,
  writeBotItemOtherDrafts
} from './bot-item-other-drafts'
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
// Why: restored-path resolution imports the store lazily; its cold import outlasts a 5s waitFor.
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))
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

it('drops the Other… words of a line once the host has the comment that answered it', async () => {
  const uid = 'other-words-delivered'
  const ask = {
    questions: ['Region?', 'Ship now?'].map((prompt) => ({
      prompt,
      options: [{ label: 'Yes' }, { label: 'No' }]
    }))
  }
  const shape = botItemQuestionShape({ text: botItemAskText(ask), ask })
  const scope = botItemOtherDraftsScope(bot, uid, 'e2')
  writeNativeChatDraftCache(
    scope,
    writeBotItemOtherDrafts(shape, [{ words: 'EU only' }, { words: 'after review' }])
  )
  host.commentOnBotItem.mockResolvedValue({ eventId: 'e3' })
  const hook = renderHook(() => useBotItemPendingComments(bot, uid, []))
  act(() =>
    hook.result.current.send('Region? → Yes', [], 'e2', 'e2', undefined, undefined, undefined, {
      askId: 'e2',
      shape,
      answers: ['Yes', null]
    })
  )
  await waitFor(() =>
    expect(readBotItemOtherDrafts(shape, readNativeChatDraftCache(scope))).toEqual([
      null,
      { words: 'after review' }
    ])
  )
})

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

it('recovers a late failure once after reassignment and retires a send confirmed by the new read', async () => {
  const uid = 'late-failure'
  const next = { ...bot, id: 'next' }
  const item = {
    ...itemAsking(uid, askEvent('e2', 'Ship it?')),
    owner: { botId: next.id, name: null }
  }
  const source = renderHook(() => useBotItemPendingComments(bot, uid, []))
  await act(async () => {
    source.result.current.send('Already sent', [], 'e2', 'e2')
    source.result.current.send('Review screenshot', ['/check.png'], 'e2')
  })
  const [first] = source.result.current.shown
  source.unmount()
  const event = {
    ...first!.event,
    id: 'e3',
    data: { text: 'Already sent', requestId: first!.requestId }
  }
  const recovery = botItemDraftRecovery(
    next,
    uid,
    item,
    { events: [event], hasEarlier: false },
    bot
  )!
  const destination = botItemCommentDraftScope(next, uid)
  const watch = renderHook(() => useSyncExternalStore(recovery.subscribe, recovery.available))
  await act(async () => settle!.refuse('item_changed'))
  expect(watch.result.current).toBe(false)
  await act(async () => settle!.refuse('not_found'))
  expect(watch.result.current).toBe(true)
  expect(readNativeChatComposerDraft(destination).text).toBe('')
  act(() => recovery.recover())
  expect(readNativeChatComposerDraft(destination)).toMatchObject({
    text: 'Review screenshot',
    images: [{ path: '/check.png' }]
  })
  const reopened = renderHook(() => useBotItemPendingComments(bot, uid, []))
  expect(reopened.result.current.shown).toEqual([])
})

it('checks older receipts before recovering the remaining comment as a literal quote', async () => {
  const uid = 'older-receipt'
  const next = { ...bot, id: 'next' }
  const item = {
    ...itemAsking(uid, askEvent('e2', 'Ship it?')),
    owner: { botId: next.id, name: null }
  }
  const quote = '> Replying to my earlier message:\n> Check the release notes.'
  const source = renderHook(() => useBotItemPendingComments(bot, uid, []))
  const recent = Array.from({ length: 50 }, (_, i) => askEvent(`e${i + 4}`, 'Ship it?'))
  const reopened = botItemDraftRecovery(next, uid, item, { events: recent, hasEarlier: true })!
  const earlier = renderHook(() => useSyncExternalStore(reopened.subscribe, reopened.available))
  expect(earlier.result.current).toBe(false)
  await act(async () => {
    source.result.current.send('Already sent', [], 'e2')
    source.result.current.send(quote, [], 'e2')
  })
  const [first] = source.result.current.shown
  expect(earlier.result.current).toBeNull()
  earlier.unmount()
  const partial = botItemDraftRecovery(next, uid, item, { events: recent, hasEarlier: true }, bot)!
  const destination = botItemCommentDraftScope(next, uid)
  await act(async () => settle!.refuse('unavailable'))
  await act(async () => settle!.refuse('not_found'))
  expect(partial.available()).toBeNull()
  partial.recover()
  expect(readNativeChatComposerDraft(destination).text).toBe('')
  const receipt = {
    ...first!.event,
    id: 'e3',
    data: { text: 'Already sent', requestId: first!.requestId }
  }
  const events = [askEvent('e2', 'Ship it?'), receipt, ...recent]
  const checked = botItemDraftRecovery(next, uid, item, { events, hasEarlier: true }, bot)!
  const watch = renderHook(() => useSyncExternalStore(checked.subscribe, checked.available))
  expect(watch.result.current).toBe(true)
  act(() => checked.recover())
  expect(readNativeChatComposerDraft(destination).text).toBe(quote)
  expect(source.result.current.shown).toEqual([])
})

it('keeps an unverifiable post pending at the history limit and recovers the next verified draft', async () => {
  const uid = 'history-limit'
  const next = { ...bot, id: 'next' }
  const first = { ...bot, id: 'first' }
  const item = {
    ...itemAsking(uid, askEvent('e2', 'Ship it?')),
    owner: { botId: next.id, name: null }
  }
  host.commentOnBotItem.mockRejectedValue(new Error('offline'))
  const source = renderHook(() => useBotItemPendingComments(bot, uid, []))
  await act(async () => {
    source.result.current.send('Possibly sent', [], 'e2')
    source.result.current.send('Later failure', [], 'e251')
  })
  writeNativeChatDraftCache(botItemCommentDraftScope(first, uid), 'Unsent')
  const events = Array.from({ length: 248 }, (_, i) => askEvent(`e${i + 4}`, 'Ship it?'))
  events.push(
    {
      id: 'e252',
      kind: 'reassigned',
      actor: { kind: 'owner' },
      at: NOW,
      data: { from: { kind: 'bot', botId: first.id }, to: { kind: 'bot', botId: bot.id } }
    },
    {
      id: 'e253',
      kind: 'reassigned',
      actor: { kind: 'owner' },
      at: NOW,
      data: { from: { kind: 'bot', botId: bot.id }, to: { kind: 'bot', botId: next.id } }
    }
  )
  const recovery = botItemDraftRecovery(next, uid, item, { events, hasEarlier: true })!
  expect(recovery.available()).toBe(true)
  act(() => recovery.recover())
  const destination = botItemCommentDraftScope(next, uid)
  expect(readNativeChatDraftCache(destination)).toBe('Later failure')
  expect(source.result.current.shown.map(({ event }) => event.data.text)).toEqual(['Possibly sent'])
  writeNativeChatDraftCache(destination, '')
  recovery.recover()
  expect(readNativeChatDraftCache(destination)).toBe('Unsent')
})

it.each(['save', 'send', 'save after failed delete'])(
  'retires a recovered comment on %s when the draft journal is full',
  async (first) => {
    const uid = `journal-full-${first}`
    const next = { ...bot, id: 'next' }
    const item = {
      ...itemAsking(uid, askEvent('e2', 'Ship it?')),
      owner: { botId: next.id, name: null }
    }
    host.commentOnBotItem.mockRejectedValueOnce(new Error('offline'))
    const source = renderHook(() => useBotItemPendingComments(bot, uid, []))
    await act(async () => source.result.current.send('Review this', [], 'e2'))
    const recovery = botItemDraftRecovery(next, uid, item, { events: [], hasEarlier: false }, bot)!
    const scope = botItemCommentDraftScope(next, uid)
    await hydrateNativeChatComposerDrafts()
    const write = Promise.withResolvers<void>()
    const storage = vi
      .spyOn(nativeChatComposerDraftStorage(), 'write')
      .mockReturnValue(write.promise)
    const remove = vi.spyOn(nativeChatComposerDraftStorage(), 'remove')
    const journal = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    try {
      if (first === 'save after failed delete') {
        remove.mockRejectedValueOnce(new Error('failed delete'))
        writeNativeChatDraftCache(scope, 'earlier draft')
        writeNativeChatDraftCache(scope, '')
      }
      act(() => recovery.recover())
      const restored = readNativeChatComposerDraft(scope)
      expect(restored.text).toBe('Review this')
      expect(source.result.current.shown).toHaveLength(1)
      if (first !== 'send') {
        await act(async () => write.resolve())
        expect(source.result.current.shown).toEqual([])
      }
      act(() => {
        clearNativeChatComposerDraftIfUnchanged(scope, restored)
      })
      expect(source.result.current.shown).toEqual([])
      expect(recovery.available()).toBe(false)
    } finally {
      write.resolve()
      remove.mockRestore()
      storage.mockRestore()
      journal.mockRestore()
    }
  }
)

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

it('enables staged remote uploads for bot-item-comment and bot-group scopes while leaving pane scopes non-staged', () => {
  expect(nativeChatDraftScopeSupportsStagedRemoteUploads(botItemCommentDraftScope(bot, 'i1'))).toBe(
    true
  )
  expect(nativeChatDraftScopeSupportsStagedRemoteUploads('bot-group:room-1')).toBe(true)
  expect(nativeChatDraftScopeSupportsStagedRemoteUploads('tab-1:leaf-1')).toBe(false)
})

const REMOTE_BOT = { id: 'agent', hostId: 'runtime:env-1' } as const
const REMOTE_SESSION = { sessionId: 'bot-item:remote', runtimeEnvironmentId: 'env-1' } as const
const EMPTY_DRAFT = { text: '', images: [], pastedTextFiles: {} }
function mockRemoteUpload(from = '/local/', to = '/remote/') {
  host.prepareUpload.mockResolvedValue({
    ok: true,
    target: {
      environmentId: 'env-1',
      sessionId: REMOTE_SESSION.sessionId,
      expectedEnvironmentPairingRevision: 1,
      expectedEnvironmentRuntimeId: 'rt-1'
    }
  })
  host.uploadPaths.mockImplementation(async (paths: string[]) => ({
    uploaded: paths.map((p) => ({ sourcePath: p, path: p.replace(from, to) })),
    failed: []
  }))
}

it('rewrites staged local paths to remote host paths before posting and skips staging for local bots', async () => {
  const uid = 'staged-remote'
  const scopeKey = botItemCommentDraftScope(REMOTE_BOT, uid)
  const localPath = '/local/paste.png'
  stageNativeChatDraftFile(scopeKey, localPath)
  mockRemoteUpload('/local/', '/remote/uploads/')
  host.commentOnBotItem.mockResolvedValue({ eventId: 'e5' })
  try {
    const remoteHook = renderHook(() =>
      useBotItemPendingComments(REMOTE_BOT, uid, [], { ...REMOTE_SESSION, worktreeId: 'wt-1' })
    )
    act(() => {
      remoteHook.result.current.send('Look [Image #1]', [localPath], 'e2')
      reconcileNativeChatStagedDraft(scopeKey, EMPTY_DRAFT)
    })
    expect(hasNativeChatStagedFiles(scopeKey)).toBe(true)
    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1), { timeout: 5000 })
    expect(host.commentOnBotItem.mock.calls[0]?.slice(0, 4)).toEqual([
      REMOTE_BOT,
      uid,
      'Look [Image #1]',
      ['/remote/uploads/paste.png']
    ])
    expect(hasNativeChatStagedFiles(scopeKey)).toBe(false)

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

it('uploads restored held-answer local images after reload on Send and Restore then Send', async () => {
  const shape = {
    body: '',
    decisions: ['Spec?', 'Ship?'].map((question) => ({ question, replies: [] }))
  }
  const local = '/tmp/held-shot.png'
  const remote = '/remote/uploads/held-shot.png'
  const answer = botItemHeldAnswer('See [Image #1]', [local])
  const prevApi: unknown = Reflect.get(window, 'api')
  Reflect.set(window, 'api', { fs: { stat: vi.fn().mockResolvedValue({ isDirectory: false }) } })
  mockRemoteUpload('/tmp/', '/remote/uploads/')
  host.commentOnBotItem.mockResolvedValue({ eventId: 'e10' })
  const scopes: string[] = []
  try {
    for (const restoreFirst of [false, true]) {
      host.uploadPaths.mockClear()
      host.commentOnBotItem.mockClear()
      const uid = `reloaded-held-image-${restoreFirst ? 'restore' : 'direct'}`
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
      act(() => hook.result.current.pending.send(text, [local], 'e2'))
      await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1), {
        timeout: 5000
      })
      expect(host.uploadPaths.mock.calls[0]?.[0]).toEqual([local])
      expect(host.commentOnBotItem.mock.calls[0]?.slice(0, 4)).toEqual([
        REMOTE_BOT,
        uid,
        text,
        [remote]
      ])
    }
  } finally {
    scopes.forEach(releaseNativeChatStagedFiles)
    Reflect.set(window, 'api', prevApi)
  }
})
