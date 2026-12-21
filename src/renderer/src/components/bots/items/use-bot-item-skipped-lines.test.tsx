// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { botItemAskText } from '../../../../../shared/bots/bot-item-ask'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import type {
  BotItemPendingComment,
  BotItemPendingIntent
} from '../../../../../shared/bots/bot-item-pending-comments'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { readNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import { useBotItemQuestionSteps } from './use-bot-item-question-steps'
import {
  botItemClearDeliveredSkippedLines,
  botItemSkippedLinesScope
} from './use-bot-item-skipped-lines'

afterEach(cleanup)

const ask = {
  questions: [
    'Use these hostnames?',
    'Go ahead without a separate OK?',
    'Post the plan first?'
  ].map((prompt) => ({ prompt, options: [{ label: 'Yes' }, { label: 'No' }] }))
}
const askEvent = (id: string, at: number): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-cos' },
  data: { text: botItemAskText(ask), ask },
  at
})
const askItem = (uid: string, askId: string): BotItem =>
  makeTestBotItem(1, {
    uid,
    status: 'needs_you',
    question: { eventId: askId, text: botItemAskText(ask) }
  })

const NO_PENDING: readonly BotItemPendingComment[] = []

function mountSteps(initialEvents: readonly BotItemEvent[], initialItem: BotItem) {
  const posted: { skipped?: readonly number[]; intent?: BotItemPendingIntent }[] = []
  const send = (
    _text: string,
    _paths: readonly string[] = [],
    _questionId?: string,
    _plain?: boolean,
    _skills?: readonly unknown[],
    skipped?: readonly number[],
    intent?: BotItemPendingIntent
  ): void => {
    posted.push({ skipped, intent })
  }
  const hook = renderHook(
    ({ events, item }: { events: readonly BotItemEvent[]; item: BotItem }) =>
      useBotItemQuestionSteps(fixtureCos, item, events, send, NO_PENDING, true),
    { initialProps: { events: initialEvents, item: initialItem } }
  )
  return { hook, posted }
}

it('persists skipped lines across remount, isolates new asks, and clears on undo, pick, and delivery', () => {
  const uid = 'skipped-persist-hook'
  const firstAsk = askEvent('e2', 1)
  const firstItem = askItem(uid, 'e2')
  const skippedScope = botItemSkippedLinesScope(fixtureCos, uid, 'e2')

  let run = mountSteps([firstAsk], firstItem)
  act(() => run.hook.result.current.steps!.pick(0, 'Yes'))
  act(() => run.hook.result.current.steps!.skip!(1, true))
  act(() => run.hook.result.current.steps!.pick(2, 'No'))
  expect(run.hook.result.current.steps!.skipped).toEqual([1])
  expect(run.hook.result.current.waitingLine).toBeNull()
  run.hook.unmount()

  run = mountSteps([firstAsk], firstItem)
  expect(run.hook.result.current.steps!.skipped).toEqual([1])
  expect(run.hook.result.current.waitingLine).toBeNull()

  // A new ask starts with no inherited skips.
  const nextAsk = askEvent('e4', 2)
  run.hook.rerender({ events: [firstAsk, nextAsk], item: askItem(uid, 'e4') })
  expect(run.hook.result.current.steps!.skipped).toEqual([])

  // Undoing skip removes the stored entry; re-skipping and delivering clears it too.
  run.hook.rerender({ events: [firstAsk], item: firstItem })
  expect(run.hook.result.current.steps!.skipped).toEqual([1])
  act(() => run.hook.result.current.steps!.skip!(1, false))
  expect(run.hook.result.current.steps!.skipped).toEqual([])
  expect(readNativeChatDraftCache(skippedScope)).toBe('')

  act(() => run.hook.result.current.steps!.skip!(1, true))
  expect(readNativeChatDraftCache(skippedScope)).not.toBe('')
  act(() => run.hook.result.current.steps!.send())
  expect(run.posted).toHaveLength(1)
  expect(run.posted[0]!.skipped).toEqual([1])
  botItemClearDeliveredSkippedLines(skippedScope, run.posted[0]!.intent!, run.posted[0]!.skipped)
  expect(readNativeChatDraftCache(skippedScope)).toBe('')

  // Picking an answer on a skipped line also clears its persisted skip.
  act(() => run.hook.result.current.steps!.skip!(1, true))
  expect(readNativeChatDraftCache(skippedScope)).not.toBe('')
  act(() => run.hook.result.current.steps!.pick(1, 'Yes', true))
  expect(readNativeChatDraftCache(skippedScope)).toBe('')
})

it('clears a reopened line and retargets the empty box when un-skipping an earlier line', () => {
  const uid = 'unskip-clears-reopened'
  const firstAsk = askEvent('u1', 1)
  const run = mountSteps([firstAsk], askItem(uid, 'u1'))

  act(() => run.hook.result.current.steps!.skip!(0, true))
  act(() => run.hook.result.current.steps!.pick(1, 'Yes', true))
  act(() => run.hook.result.current.steps!.reopen(1))
  expect(run.hook.result.current.steps!.reopened).toBe(1)

  act(() => run.hook.result.current.steps!.skip!(0, false))
  expect(run.hook.result.current.steps!.reopened).toBeNull()
  expect(run.hook.result.current.steps!.skipped).toEqual([])
  expect(run.hook.result.current.waitingLine?.line).toBe('Use these hostnames?')
})
