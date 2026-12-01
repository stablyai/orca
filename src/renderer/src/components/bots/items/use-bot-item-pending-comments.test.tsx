// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { sentBotItemCommentSkills } from '../../../../../shared/bots/bot-item-comment-skills'
import { promptSkillRefs } from '../../native-chat/composer/editor/native-chat-prompt-document'
import { botItemAskText } from '../../../../../shared/bots/bot-item-ask'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../native-chat/drafts/native-chat-composer-draft-store'
import { writeNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import { botItemCommentDraftScope } from './bot-item-comment-draft'
import {
  botItemHeldAnswer,
  botItemHeldAnswersComment,
  writeBotItemHeldAnswers
} from '../../../../../shared/bots/bot-item-held-answers'
import { botItemHeldAnswersScope } from './bot-item-held-answers'
import { useBotItemPendingComments } from './use-bot-item-pending-comments'
import { useBotItemQuestionSteps } from './use-bot-item-question-steps'
import { useBotItemView } from './use-bot-item-view'

const host = vi.hoisted(() => ({
  showBotItem: vi.fn(),
  commentOnBotItem: vi.fn()
}))
vi.mock('./use-bot-items', () => ({
  showBotItem: host.showBotItem,
  commentOnBotItem: host.commentOnBotItem
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn() } }))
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
let settle: { refuse: (code: string) => void; accept: (eventId: string) => void } | null = null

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
      new Promise((resolve, reject) => {
        settle = {
          refuse: (code) => reject(Object.assign(new Error(code), { code })),
          accept: (eventId) => resolve({ eventId })
        }
      })
  )
})
afterEach(cleanup)

// The item's view and its sent comments, as BotItemView holds them.
function openItem(uid: string) {
  return renderHook(() => {
    const view = useBotItemView(bot, uid)
    const pending = useBotItemPendingComments(bot, uid, view)
    return { view, pending }
  })
}

async function shown(
  hook: ReturnType<typeof openItem>,
  check: (view: ReturnType<typeof openItem>['result']['current']['view']) => boolean
): Promise<void> {
  await waitFor(() => expect(check(hook.result.current.view)).toBe(true))
}

function rejectForLength(text: string): void {
  host.commentOnBotItem.mockRejectedValue(
    new RuntimeRpcCallError({
      id: 'sample-rpc',
      ok: false,
      _meta: { runtimeId: 'sample' },
      error: {
        code: 'invalid_argument',
        message: `text is ${text.length} characters; the limit is 8000. Put the details in a file and link it.`
      }
    })
  )
}

it.each(['refusal', 'confirmation', 'new question', 'invalid acknowledgement'] as const)(
  'blocks a recovered draft until the quick answer to its question settles (%s)',
  async (outcome) => {
    const uid = `recovered-during-send-${outcome}`
    const ask = askEvent('e2', 'Original question?')
    const initial = { item: itemAsking(uid, ask), eventsRead: true, events: [ask] }
    const scope = botItemCommentDraftScope(bot, uid)
    const words = 'The edited answer'
    updateNativeChatComposerDraft(
      scope,
      { text: words, recoveredBotItemReplyTo: 'e2:0' },
      'immediate'
    )
    const reply = renderHook(
      (view) => {
        const pending = useBotItemPendingComments(bot, uid, view)
        return useBotItemQuestionSteps(
          bot,
          view.item,
          view.events,
          (text, paths = [], ...args) =>
            pending.send(text, paths, view.events.at(-1)?.id ?? null, ...args),
          pending.shown,
          view.eventsRead
        )
      },
      { initialProps: initial }
    )
    act(() => {
      reply.result.current.quick('Yes')
      expect(reply.result.current.fromBox(words, [], 'e2:0')).toEqual({ kind: 'answer-in-flight' })
    })
    expect(reply.result.current.waitingLine).toBeNull()
    expect(readNativeChatComposerDraft(scope).text).toBe(words)
    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(1))
    if (outcome !== 'refusal') {
      const newerQuestion = outcome !== 'confirmation'
      const nextAsk = askEvent('e4', 'A different question?')
      const next = { ...initial, item: itemAsking(uid, nextAsk), events: [nextAsk] }
      const expectBlocked = () => {
        expect(reply.result.current.waitingLine).toBeNull()
        act(() =>
          expect(reply.result.current.fromBox(words, [], null)).toEqual({
            kind: 'answer-in-flight'
          })
        )
        expect(readNativeChatComposerDraft(scope).text).toBe(words)
        expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
      }
      if (newerQuestion) {
        reply.rerender(next)
        expectBlocked()
        reply.rerender({ ...next, eventsRead: false })
      }
      await act(async () =>
        settle!.accept(outcome === 'invalid acknowledgement' ? 'not-an-event-id' : 'e3')
      )
      expectBlocked()
      reply.rerender(
        newerQuestion
          ? next
          : {
              ...initial,
              item: { ...initial.item, status: 'working', question: null, waitingAsk: undefined },
              events: [
                ask,
                {
                  id: 'e3',
                  actor: { kind: 'owner' },
                  kind: 'commented',
                  at: NOW,
                  data: { text: 'Yes', answers: 'e2' }
                }
              ]
            }
      )
      if (outcome === 'invalid acknowledgement') {
        expectBlocked()
        return
      }
    } else {
      await act(async () => settle!.refuse('unavailable'))
    }
    const line = reply.result.current.waitingLine?.id ?? null
    expect(line).toBe(outcome === 'refusal' ? 'e2:0' : null)
    act(() => void reply.result.current.fromBox(words, [], line))
    await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(2))
    const call = host.commentOnBotItem.mock.calls[1]!
    expect(call[2]).toBe(words)
    expect(call.slice(5, 7)).toEqual(outcome === 'refusal' ? ['e2', false] : [undefined, true])
  }
)

it.each(['active', 'replaced', 'divergent'] as const)(
  'restores a confirmed length refusal with a safe target (%s)',
  async (scenario) => {
    const uid = `oversized-reply-${scenario}`
    const draftScope = botItemCommentDraftScope(bot, uid)
    const firstAsk = askEvent('e2', 'Original question?')
    hostAsks(uid, firstAsk)
    if (scenario === 'replaced') {
      hostAsks(uid, askEvent('e3', 'New question?'))
    }
    const shape = {
      body: '',
      decisions: (scenario === 'divergent' ? ['First?', 'Second?'] : ['Original question?']).map(
        (question) => ({ question, replies: [] })
      )
    }
    const image = '/synthetic/evidence.png'
    const skill = { name: 'review', path: '/synthetic/review/SKILL.md' }
    const text = `${'example\n'.repeat(1100)}[Image #1] /review`
    rejectForLength(text)
    const open = openItem(uid)
    await shown(open, (view) => view.eventsRead)
    act(() =>
      open.result.current.pending.send(text, [image], 'e2', 'e2', false, [skill], [], {
        askId: 'e2',
        shape,
        answers: [text]
      })
    )
    await waitFor(() =>
      expect(open.result.current.pending.shown[0]?.editableRefusal).toBe('length')
    )
    const published: (string | undefined)[] = []
    const unsubscribe = subscribeToNativeChatComposerDraft(draftScope, () => {
      const changed = readNativeChatComposerDraft(draftScope)
      if (changed.text) {
        published.push(changed.recoveredBotItemReplyTo)
      }
    })
    act(() => open.result.current.pending.recover?.(open.result.current.pending.shown[0]!.event.id))
    unsubscribe()
    const draft = readNativeChatComposerDraft(draftScope)
    expect(draft.text).toContain('example\nexample')
    expect(draft.images.map(({ path }) => path)).toEqual([image])
    expect(JSON.stringify(draft.document)).toContain(skill.path)
    expect(draft.recoveredBotItemReplyTo).toBe(scenario === 'active' ? 'e2:0' : 'separate')
    expect(published).toEqual([draft.recoveredBotItemReplyTo])
    expect(open.result.current.pending.shown).toEqual([])
    expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
  }
)

it.each(['exact-refs', 'older-snapshot'] as const)(
  'recovers a refused summary with its own media and same-name skills (%s)',
  async (snapshot) => {
    const uid = `oversized-pending-ride-along-${snapshot}`
    const shape = {
      body: '',
      decisions: ['First?', 'Second?'].map((question) => ({ question, replies: [] }))
    }
    const heldSkill = { name: 'review', path: '/synthetic/held/SKILL.md' }
    const firstPath = '/synthetic/first.png'
    const first = botItemHeldAnswer('First answer [Image #1] /review', [firstPath], [heldSkill])
    const ridePath = '/synthetic/ride.png'
    const rideSkill = { name: 'review', path: '/synthetic/ride/SKILL.md' }
    const ride = botItemHeldAnswer(
      `${'sample\n'.repeat(1400)}[Image #1] /review`,
      [ridePath],
      [rideSkill]
    )
    const held = writeBotItemHeldAnswers(shape, [first, null])
    const heldScope = botItemHeldAnswersScope(bot, uid, 'e2')
    const draftScope = botItemCommentDraftScope(bot, uid)
    writeNativeChatDraftCache(heldScope, held)
    writeNativeChatDraftCache(draftScope, 'another draft')
    const comment = botItemHeldAnswersComment(shape, [first, null], ride)
    hostAsks(uid, askEvent('e2', 'First?'))
    rejectForLength(comment.text)
    const view = openItem(uid)
    await shown(view, (read) => read.eventsRead)
    act(() =>
      view.result.current.pending.send(
        comment.text,
        comment.paths,
        'e2',
        'e2',
        false,
        comment.skills,
        [],
        {
          askId: 'e2',
          shape,
          answers: comment.answers,
          rideAlongText: ride.words,
          ...(snapshot === 'exact-refs' ? { rideAlongSkills: ride.skills } : {})
        }
      )
    )
    await waitFor(() =>
      expect(view.result.current.pending.shown[0]?.editableRefusal).toBe('length')
    )
    const id = view.result.current.pending.shown[0]!.event.id
    act(() => view.result.current.pending.recover?.(id))
    expect(readNativeChatComposerDraft(draftScope).text).toBe('another draft')
    expect(view.result.current.pending.shown).toHaveLength(1)

    act(() => {
      writeNativeChatDraftCache(draftScope, '')
      view.result.current.pending.recover?.(id)
    })
    const draft = readNativeChatComposerDraft(draftScope)
    expect(draft.text).toContain('sample\nsample\n')
    if (snapshot === 'exact-refs') {
      expect(draft.text).not.toContain('First answer')
      expect(draft.images.map(({ path }) => path)).toEqual([ridePath])
      expect(
        sentBotItemCommentSkills(draft.text, promptSkillRefs(draft.document), 'claude')
      ).toEqual([rideSkill])
    } else {
      expect(draft.text).toContain('First answer')
      expect(draft.images.map(({ path }) => path)).toEqual([firstPath, ridePath])
      expect(
        sentBotItemCommentSkills(draft.text, promptSkillRefs(draft.document), 'claude')
      ).toEqual([heldSkill, rideSkill])
    }
    expect(readNativeChatComposerDraft(heldScope).text).toBe(held)
    expect(draft.recoveredBotItemReplyTo).toBe('separate')
    expect(view.result.current.pending.shown).toEqual([])
    expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
  }
)

it('keeps a refused reply only in Activity when the recovery journal cannot save it', async () => {
  const uid = 'oversized-pending-journal-refused'
  const scope = botItemCommentDraftScope(bot, uid)
  const text = 'Sample output '.repeat(700).trim()
  hostAsks(uid, askEvent('e2', 'Sample question?'))
  rejectForLength(text)
  const view = openItem(uid)
  await shown(view, (read) => read.eventsRead)
  act(() => view.result.current.pending.send(text, [], 'e2', 'e2'))
  await waitFor(() => expect(view.result.current.pending.shown[0]?.editableRefusal).toBe('length'))
  const id = view.result.current.pending.shown[0]!.event.id
  const write = localStorage.setItem.bind(localStorage)
  const storage = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (key === 'orca:nativeChatComposerDraftJournal:v1') {
      throw new DOMException('Storage full', 'QuotaExceededError')
    }
    write(key, value)
  })
  try {
    act(() => view.result.current.pending.recover?.(id))
    expect(readNativeChatComposerDraft(scope).text).toBe('')
    expect(readNativeChatComposerDraft(scope).recoveredBotItemReplyTo).toBeUndefined()
    expect(view.result.current.pending.shown[0]?.event.id).toBe(id)
    expect(toast.error).toHaveBeenLastCalledWith(
      'Could not save the draft. Your unsent reply is still in Activity.'
    )
  } finally {
    storage.mockRestore()
  }
  act(() => view.result.current.pending.recover?.(id))
  expect(readNativeChatComposerDraft(scope).text).toBe(text)
  expect(readNativeChatComposerDraft(scope).recoveredBotItemReplyTo).toBe('e2:0')
  expect(view.result.current.pending.shown).toEqual([])
  expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
})

it('keeps a recovered reply intact when the host replaces its question during send', async () => {
  const uid = 'recovered-then-replaced-in-rpc'
  const scope = botItemCommentDraftScope(bot, uid)
  hostAsks(uid, askEvent('e2', 'Original question?'))
  const view = openItem(uid)
  await shown(view, (read) => read.eventsRead)
  const words = 'Shortened reply [Image #1] /review'
  const image = '/synthetic/recovered.png'
  const skill = { name: 'review', path: '/synthetic/review/SKILL.md' }
  hostAsks(uid, askEvent('e3', 'New question?'))
  host.commentOnBotItem.mockRejectedValue(
    new RuntimeRpcCallError({
      id: 'sample-rpc',
      ok: false,
      error: { code: 'item_changed', message: 'New question' }
    })
  )
  act(() => {
    view.result.current.pending.send(words, [image], 'e2', 'e2', false, [skill], [], {
      askId: 'e2',
      shape: { body: '', decisions: [] },
      answers: [words],
      recovered: true
    })
    writeNativeChatDraftCache(scope, 'Unrelated draft')
  })
  await waitFor(() =>
    expect(view.result.current.pending.shown[0]?.editableRefusal).toBe('replaced')
  )
  const id = view.result.current.pending.shown[0]!.event.id
  act(() => view.result.current.pending.recover?.(id))
  expect(readNativeChatComposerDraft(scope).text).toBe('Unrelated draft')
  expect(view.result.current.pending.shown).toHaveLength(1)
  act(() => {
    writeNativeChatDraftCache(scope, '')
    view.result.current.pending.recover?.(id)
  })
  const draft = readNativeChatComposerDraft(scope)
  expect(draft.text).toContain('Shortened reply')
  expect(draft.images.map(({ path }) => path)).toEqual([image])
  expect(JSON.stringify(draft.document)).toContain(skill.path)
  expect(draft.recoveredBotItemReplyTo).toBe('separate')
  expect(view.result.current.pending.shown).toEqual([])
  expect(host.commentOnBotItem).toHaveBeenCalledTimes(1)
})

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
  act(() => view.result.current.pending.recover?.(view.result.current.pending.shown[0]!.event.id))
  expect(view.result.current.pending.shown).toHaveLength(1)
  act(() => view.result.current.pending.retry(view.result.current.pending.shown[0]!.event.id))
  await waitFor(() => expect(host.commentOnBotItem).toHaveBeenCalledTimes(2))
  expect(host.commentOnBotItem.mock.calls[1]![4]).toBe(host.commentOnBotItem.mock.calls[0]![4])
  hostAsks(uid, askEvent('e3', 'Merge PR #22 and #23?'))
  await act(async () => settle!.refuse('item_changed'))
  await shown(view, (read) => read.item?.waitingAsk === 'e3')
})
