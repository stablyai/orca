// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { botItemAskText, botItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import { botItemActorName } from '../../../../../shared/bots/bot-item-actor-name'
import {
  botItemHeldAnswer,
  writeBotItemHeldAnswers
} from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../native-chat/drafts/native-chat-composer-draft-store'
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
import { botItemCommentDraftScope } from './bot-item-comment-draft'
import {
  botItemHeldAnswersScope,
  returnBotItemHeldAnswer,
  useBotItemHeldAnswers
} from './bot-item-held-answers'
import {
  botItemOtherDraftsScope,
  readBotItemLineDrafts,
  writeBotItemLineDrafts
} from './bot-item-other-drafts'
import { botItemSkippedLinesScope, writeBotItemSkippedLines } from './use-bot-item-skipped-lines'
import { useBotItemPendingComments } from './use-bot-item-pending-comments'
import { rereadBotItemView, useBotItemView } from './use-bot-item-view'
import {
  getLiveItem,
  getTakenAnswer,
  liveItemKey,
  rereadLiveItem,
  subscribeLiveItem
} from '../../native-chat/bot-items/bot-item-live-cache'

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
const PAGE = 50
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
      const later = events.filter(({ id }) => Number(id.slice(1)) > after)
      const shownNow = page.after ? later.slice(0, PAGE) : later.slice(-PAGE)
      return {
        item,
        events: shownNow,
        ...(page.after && later.length > PAGE ? { nextCursor: shownNow.at(-1)!.id } : {})
      }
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
    writeBotItemLineDrafts(shape, [{ words: 'EU only' }, { words: 'after review' }])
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
    expect(
      readBotItemLineDrafts(shape, readNativeChatDraftCache(scope)).map((line) => line.words)
    ).toEqual(['', 'after review'])
  )
})

it('clears persisted skipped lines once the host has the delivered send', async () => {
  const uid = 'skipped-lines-delivered'
  const ask = {
    questions: ['Region?', 'Rollout?', 'Ship now?'].map((prompt) => ({
      prompt,
      options: [{ label: 'Yes' }, { label: 'No' }]
    }))
  }
  const shape = botItemQuestionShape({ text: botItemAskText(ask), ask })
  const skippedScope = botItemSkippedLinesScope(bot, uid, 'e2')
  writeNativeChatDraftCache(skippedScope, writeBotItemSkippedLines(shape, [false, true, false]))
  host.commentOnBotItem.mockResolvedValue({ eventId: 'e3' })
  const hook = renderHook(() => useBotItemPendingComments(bot, uid, []))
  act(() =>
    hook.result.current.send('Region? → Yes\nShip now? → No', [], 'e2', 'e2', false, [], [1], {
      askId: 'e2',
      shape,
      answers: ['Yes', null, 'No']
    })
  )
  await waitFor(() => expect(readNativeChatDraftCache(skippedScope)).toBe(''))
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

const YES_NO = { body: '', decisions: [{ question: 'Merge PR #22?', replies: [] }] }
const yesTo = (askId: string) => ({ askId, shape: YES_NO, answers: ['Yes'] })

it("tells the ask's chat row its answer was taken when the item's read shows it before the send returns", async () => {
  const uid = 'read-before-reply'
  hostAsks(uid, askEvent('e2', 'Merge PR #22?'))
  const row = vi.fn()
  const leave = subscribeLiveItem(bot, uid, row)
  const item = openItem(uid)
  await shown(item, (view) => view.eventsRead)
  act(() => item.result.current.pending.send('Yes', [], 'e2', 'e2', false, [], [], yesTo('e2')))
  await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1))
  row.mockClear()

  const requestId = String(host.commentOnBotItem.mock.calls[0]?.[4])
  items.get(uid)!.events.push({
    id: 'e3',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Yes', requestId },
    at: NOW
  })
  act(() => rereadBotItemView(bot, uid))
  await waitFor(() => expect(item.result.current.pending.shown).toEqual([]))
  expect(getTakenAnswer(liveItemKey(bot, uid), 'e2')).toBe('Yes')
  expect(row).toHaveBeenCalled()
  leave()
})

const ownerComment = (id: string, requestId?: string): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { text: 'Yes', ...(requestId ? { requestId } : {}) },
  at: NOW
})

// A chat row's answer, posted and waiting for the host's reply, with its line's draft still kept.
async function answerInFlight(uid: string) {
  hostAsks(uid, askEvent('e2', 'Merge PR #22?'))
  const leave = subscribeLiveItem(bot, uid, () => {})
  await waitFor(() => expect(reads(uid)).toBe(1))
  const drafts = botItemOtherDraftsScope(bot, uid, 'e2')
  const type = (words: string): void =>
    writeNativeChatDraftCache(drafts, writeBotItemLineDrafts(YES_NO, [{ words }]))
  const draft = (): string =>
    readBotItemLineDrafts(YES_NO, readNativeChatDraftCache(drafts))[0]?.words ?? ''
  type('Yes')
  const row = renderHook(() => useBotItemPendingComments(bot, uid, null))
  act(() => row.result.current.send('Yes', [], 'e2', 'e2', false, [], [], yesTo('e2')))
  await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1))
  const requestId = String(host.commentOnBotItem.mock.calls[0]?.[4])
  const hostStores = (...events: BotItemEvent[]): void => {
    const now = items.get(uid)!
    now.events.push(...events)
    now.item = { ...now.item, lastEventId: events.at(-1)!.id }
  }
  return { row, leave, type, draft, requestId, hostStores }
}

it("clears a chat row's answer the host stored though its reply was lost, by the row's own read", async () => {
  const uid = 'lost-reply'
  const { row, leave, draft, requestId, hostStores } = await answerInFlight(uid)
  await act(async () => settle!.refuse('unavailable'))
  expect(row.result.current.shown[0]?.failed).toBe(true)
  // Found past the first page too, since the next read starts after all of them.
  const others = Array.from({ length: PAGE + 5 }, (_, index) => ownerComment(`e${index + 3}`))
  hostStores(...others, ownerComment(`e${PAGE + 8}`, requestId), ownerComment(`e${PAGE + 9}`))
  act(() => rereadLiveItem(bot, uid))
  await waitFor(() => expect(row.result.current.shown).toEqual([]))
  expect(draft()).toBe('')
  leave()
})

it("finds a chat row's lost reply after its item left the cache, though it is off the newest page", async () => {
  const uid = 'evicted'
  const { row, leave, requestId, hostStores } = await answerInFlight(uid)
  await act(async () => settle!.refuse('unavailable'))
  leave()
  // Enough other items to push this one out.
  for (let index = 0; index < 201; index += 1) {
    const other = `evicts-${index}`
    hostAsks(other, askEvent('e2', 'Ship it?'))
    const leaveOther = subscribeLiveItem(bot, other, () => {})
    await waitFor(() => expect(getLiveItem(liveItemKey(bot, other))).not.toBeNull())
    leaveOther()
  }
  expect(getLiveItem(liveItemKey(bot, uid))).toBeNull()
  const others = Array.from({ length: 2 * PAGE }, (_, index) => ownerComment(`e${index + 4}`))
  hostStores(ownerComment('e3', requestId), ...others)
  const leaveAgain = subscribeLiveItem(bot, uid, () => {})
  await waitFor(() => expect(row.result.current.shown).toEqual([]))
  leaveAgain()
})

it('reports no failure for an answer a read confirmed before its reply was lost', async () => {
  const uid = 'confirmed-then-lost'
  const { row, leave, requestId, hostStores } = await answerInFlight(uid)
  hostStores(ownerComment('e3', requestId))
  act(() => rereadLiveItem(bot, uid))
  await waitFor(() => expect(row.result.current.shown).toEqual([]))
  await act(async () => settle!.refuse('unavailable'))
  expect(toast.error).not.toHaveBeenCalled()
  leave()
})

it("keeps the row's confirmation when the item's view closes before its own read", async () => {
  const uid = 'view-closes'
  const { row, leave, draft, requestId, hostStores } = await answerInFlight(uid)
  const item = openItem(uid)
  await shown(item, (view) => view.eventsRead)
  hostStores(ownerComment('e3', requestId))
  act(() => rereadLiveItem(bot, uid))
  // Still shown for the open view, as taken.
  await waitFor(() => expect(row.result.current.shown[0]?.eventId).toBe('e3'))
  expect(draft()).toBe('')
  await act(async () => settle!.refuse('unavailable'))
  expect(row.result.current.shown[0]?.failed).toBe(false)
  item.unmount()
  act(() => rereadLiveItem(bot, uid))
  await waitFor(() => expect(row.result.current.shown).toEqual([]))
  leave()
})

it('keeps words typed between the read that confirms an answer and its reply', async () => {
  const uid = 'typed-between'
  let reply: (result: unknown) => void = () => {}
  host.commentOnBotItem.mockImplementation(() => new Promise((resolve) => (reply = resolve)))
  const { row, leave, type, draft, requestId, hostStores } = await answerInFlight(uid)
  hostStores(ownerComment('e3', requestId))
  act(() => rereadLiveItem(bot, uid))
  await waitFor(() => expect(row.result.current.shown).toEqual([]))
  expect(draft()).toBe('')
  type('Wait for CI')
  await act(async () => reply({ eventId: 'e3' }))
  expect(draft()).toBe('Wait for CI')
  leave()
})

it("leaves nothing pending once the host takes a chat row's answer, unless the item's view has yet to read it", async () => {
  host.commentOnBotItem.mockResolvedValue({ eventId: 'e9' })
  for (const viewOpen of [false, true]) {
    host.commentOnBotItem.mockClear()
    const uid = `from-chat-${viewOpen}`
    hostAsks(uid, askEvent('e2', 'Merge PR #22?'))
    if (viewOpen) {
      const item = openItem(uid)
      await shown(item, (view) => view.eventsRead)
    }
    const row = renderHook(() => useBotItemPendingComments(bot, uid, null))
    act(() => row.result.current.send('Yes', [], 'e2', 'e2', false, [], [], yesTo('e2')))
    expect(row.result.current.shown).toHaveLength(1)
    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(row.result.current.shown.map(({ eventId }) => eventId)).toEqual(viewOpen ? ['e9'] : [])
  }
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
