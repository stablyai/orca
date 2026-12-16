// @vitest-environment happy-dom
import { useEffect, useSyncExternalStore } from 'react'
import { act, renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { botItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import { hydrateNativeChatComposerDrafts } from '../../native-chat/drafts/native-chat-composer-draft-load'
import { nativeChatComposerDraftStorage } from '../../native-chat/drafts/native-chat-composer-draft-storage'
import {
  hasRestoredNativeChatDraftPaths,
  releaseNativeChatStagedFiles
} from '../../native-chat/drafts/native-chat-draft-attachment-staging'
import { createBotItemPendingCommentsHook } from '../../../../../shared/bots/bot-item-pending-comments'
import {
  botItemHeldAnswer,
  writeBotItemHeldAnswers
} from '../../../../../shared/bots/bot-item-held-answers'
import { botItemHeldAnswersScope } from './bot-item-held-answers'
import { botItemOtherDraftsScope, writeBotItemOtherDrafts } from './bot-item-other-drafts'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '../../native-chat/drafts/native-chat-composer-draft-store'
import { writeNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import {
  botItemCommentDraftScope,
  botItemDraftRecovery,
  returnBotItemCommentDraft
} from './bot-item-comment-draft'

const usePendingComments = createBotItemPendingCommentsHook({ useEffect, useSyncExternalStore })
const bot = { id: 'agent', hostId: 'local' } as const

// A typed reply to a question the agent has since replaced: the host refuses it.
async function refusedReply(uid: string, typedSince: string): Promise<string> {
  const scope = botItemCommentDraftScope(bot, uid)
  const hook = renderHook(() =>
    usePendingComments(uid, [], {
      post: () =>
        Promise.reject(Object.assign(new Error('new question'), { code: 'item_changed' })),
      failed: () => {},
      returnText: (text) => returnBotItemCommentDraft(bot, uid, text),
      refresh: () => {},
      requestIds: true,
      questionIds: true,
      plain: true
    })
  )
  await act(async () => {
    hook.result.current.send('the internal ones', [], null, 'e2')
    writeNativeChatDraftCache(scope, typedSince)
  })
  expect(hook.result.current.shown).toEqual([])
  return readNativeChatComposerDraft(scope).text
}

it('puts a refused reply back in an empty comment box', async () => {
  expect(await refusedReply('empty', '')).toBe('the internal ones')
})

it('keeps what the owner typed after sending', async () => {
  expect(await refusedReply('typed', 'something else')).toBe('something else')
})

it('recovers a reassigned draft only for the same host, UID and empty destination', () => {
  const next = { ...bot, id: 'next' }
  const item = makeTestBotItem(42, { owner: { botId: 'next', name: null } })
  const source = botItemCommentDraftScope(bot, item.uid)
  const destination = botItemCommentDraftScope(next, item.uid)
  const read = { events: [], hasEarlier: false }
  const draft = { text: 'keep this', images: [{ id: 'i1', path: '/attachment' }] }
  updateNativeChatComposerDraft(source, draft, 'immediate')
  expect(botItemDraftRecovery(next, 'other', item, read, bot)).toBeNull()
  expect(botItemDraftRecovery(bot, item.uid, item, read, next)).toBeNull()
  expect(
    botItemDraftRecovery({ ...next, hostId: 'runtime:away' }, item.uid, item, read, bot)
  ).toBeNull()
  const recovery = botItemDraftRecovery(next, item.uid, item, read, bot)!
  expect(recovery.available()).toBe(true)
  writeNativeChatDraftCache(destination, 'started here')
  recovery.recover()
  expect(readNativeChatComposerDraft(destination).text).toBe('started here')
  expect(readNativeChatComposerDraft(source)).toMatchObject(draft)
  writeNativeChatDraftCache(destination, '')
  recovery.recover()
  expect(readNativeChatComposerDraft(destination)).toMatchObject(draft)
  expect(readNativeChatComposerDraft(source)).toMatchObject({ text: '', images: [] })
})

it('offers the nearest remaining draft along a continuous reassignment history on reopen', () => {
  const middle = { ...bot, id: 'middle' }
  const current = { ...bot, id: 'current' }
  const item = makeTestBotItem(43, { owner: { botId: current.id, name: null } })
  const assignee = (id: string | null) => (id ? { kind: 'bot', botId: id } : { kind: 'owner' })
  const change = (at: number, from: string | null, to: string | null): BotItemEvent => ({
    id: `e${at}`,
    kind: 'reassigned',
    actor: { kind: 'owner' },
    data: { from: assignee(from), to: assignee(to) },
    at
  })
  const events = [
    change(1, bot.id, null),
    change(2, null, current.id),
    change(3, current.id, middle.id),
    change(4, middle.id, current.id)
  ]
  const first = botItemCommentDraftScope(bot, item.uid)
  const second = botItemCommentDraftScope(middle, item.uid)
  const destination = botItemCommentDraftScope(current, item.uid)
  const activity = Array.from({ length: 250 }, (_, index): BotItemEvent => ({
    id: `e${index + 5}`,
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Update' },
    at: index + 5
  }))
  const recent = activity.slice(0, 50)
  const partial = (events: BotItemEvent[]) =>
    botItemDraftRecovery(current, item.uid, item, { events, hasEarlier: true })
  const buried = partial(recent)!
  const changes: (boolean | null)[] = []
  const stop = buried.subscribe(() => changes.push(buried.available()))
  writeNativeChatDraftCache(
    botItemCommentDraftScope({ ...bot, hostId: 'runtime:away' }, item.uid),
    'away'
  )
  writeNativeChatDraftCache(botItemCommentDraftScope(bot, 'other'), 'other')
  expect(buried.available()).toBe(false)
  writeNativeChatDraftCache(first, 'original')
  stop()
  expect(changes).toEqual([null])
  buried.recover()
  expect(readNativeChatComposerDraft(destination).text).toBe('')
  expect(partial([events[2], ...recent])).toBeNull()
  expect(partial(activity)).toBeNull()
  const read = { events: [...events, ...recent], hasEarlier: false }
  expect(botItemDraftRecovery(current, item.uid, item, read, middle)?.available()).toBe(true)
  const reopened = botItemDraftRecovery(current, item.uid, item, read)!
  expect(reopened.available()).toBe(true)
  writeNativeChatDraftCache(second, 'nearer')
  reopened.recover()
  expect(readNativeChatComposerDraft(destination).text).toBe('nearer')
  expect(readNativeChatComposerDraft(first).text).toBe('original')
  writeNativeChatDraftCache(destination, '')
  reopened.recover()
  expect(readNativeChatComposerDraft(destination).text).toBe('original')
})

it('recovers unsent answers by their original questions once the owner and ask are verified', () => {
  const next = { ...bot, id: 'next' }
  const item = makeTestBotItem(44, { owner: { botId: next.id, name: null } })
  const ask: BotItemEvent = {
    id: 'e2',
    kind: 'commented',
    actor: { kind: 'bot', botId: bot.id, chatId: 'chat' },
    data: {
      ask: {
        questions: [
          { prompt: 'Region?', options: [] },
          { prompt: 'Ship?', options: [] },
          { prompt: 'Review?', multi: true, options: [{ label: 'A' }, { label: 'B' }] }
        ]
      }
    },
    at: 2
  }
  const changed: BotItemEvent = {
    id: 'e3',
    kind: 'reassigned',
    actor: { kind: 'owner' },
    data: { from: { kind: 'bot', botId: bot.id }, to: { kind: 'bot', botId: next.id } },
    at: 3
  }
  const held = botItemHeldAnswersScope(bot, item.uid, 'e2')
  const other = botItemOtherDraftsScope(bot, item.uid, 'e2')
  const destination = botItemCommentDraftScope(next, item.uid)
  const shape = {
    body: '',
    decisions: ['Ship?', 'Review?', 'Region?'].map((question) => ({ question, replies: [] }))
  }
  const partial = botItemDraftRecovery(next, item.uid, item, {
    events: [changed],
    hasEarlier: true
  })!
  expect(partial.available()).toBe(false)
  writeNativeChatDraftCache(
    other,
    writeBotItemOtherDrafts(shape, [
      null,
      { words: 'Also\n  check this', labels: ['B'] },
      { words: 'EU only' }
    ])
  )
  expect(partial.available()).toBeNull()
  partial.recover()
  expect(readNativeChatComposerDraft(destination).text).toBe('')
  writeNativeChatDraftCache(
    held,
    writeBotItemHeldAnswers(shape, [
      botItemHeldAnswer('See @"/tmp/two  spaces.txt"\n\nThen ship'),
      botItemHeldAnswer('A'),
      null
    ])
  )
  const read = { events: [ask, changed], hasEarlier: false }
  const recovery = botItemDraftRecovery(next, item.uid, item, read)!
  expect(recovery.available()).toBe(true)
  recovery.recover()
  expect(readNativeChatComposerDraft(destination).text).toBe(
    'Region? → EU only\nShip? → See @"/tmp/two  spaces.txt"\n\nThen ship\nReview? → B, Also\n  check this'
  )
  writeNativeChatDraftCache(destination, '')
  expect(recovery.available()).toBe(false)
  expect(readNativeChatComposerDraft(held).text).toBe('')
  expect(readNativeChatComposerDraft(other).text).toBe('')
})

it('keeps the original held image through two moves until the final box commits', async () => {
  await hydrateNativeChatComposerDrafts()
  const owner = { hostId: 'runtime:away', id: 'original' } as const
  const middle = { ...owner, id: 'middle' }
  const final = { ...owner, id: 'final' }
  const item = makeTestBotItem(45, { owner: { botId: middle.id, name: null } })
  const ask: BotItemEvent = {
    id: 'e1',
    kind: 'commented',
    actor: { kind: 'bot', botId: owner.id, chatId: 'chat' },
    data: { ask: { questions: ['Design?', 'Ship?'].map((prompt) => ({ prompt, options: [] })) } },
    at: 1
  }
  const held = botItemHeldAnswersScope(owner, item.uid, ask.id)
  const first = botItemCommentDraftScope(middle, item.uid)
  const last = botItemCommentDraftScope(final, item.uid)
  const original = writeBotItemHeldAnswers(botItemQuestionShape(ask.data), [
    botItemHeldAnswer('See [Image #1]', ['/tmp/design.png']),
    null
  ])
  updateNativeChatComposerDraft(held, { text: original }, 'immediate')
  const storage = nativeChatComposerDraftStorage()
  const save = storage.write.bind(storage)
  const intermediate = Promise.withResolvers<void>()
  const destination = Promise.withResolvers<void>()
  const writes = vi
    .spyOn(storage, 'write')
    .mockImplementation((scope, draft) =>
      scope === first
        ? intermediate.promise
        : scope === last
          ? destination.promise
          : save(scope, draft)
    )
  const journal = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  try {
    const read = { events: [ask], hasEarlier: false }
    botItemDraftRecovery(middle, item.uid, item, read, owner)!.recover()
    expect(hasRestoredNativeChatDraftPaths(first)).toBe(true)
    const moved = { ...item, owner: { botId: final.id, name: null } }
    botItemDraftRecovery(final, item.uid, moved, read, middle)!.recover()
    expect(readNativeChatComposerDraft(first).images).toEqual([])
    expect(readNativeChatComposerDraft(last).images).toMatchObject([{ path: '/tmp/design.png' }])
    expect(hasRestoredNativeChatDraftPaths(last)).toBe(true)
    intermediate.resolve()
    await intermediate.promise
    expect(readNativeChatComposerDraft(held).text).toBe(original)
    destination.resolve()
    await destination.promise
    expect(readNativeChatComposerDraft(held).text).toBe('')
  } finally {
    intermediate.resolve()
    destination.resolve()
    writes.mockRestore()
    journal.mockRestore()
    releaseNativeChatStagedFiles(last)
  }
})
