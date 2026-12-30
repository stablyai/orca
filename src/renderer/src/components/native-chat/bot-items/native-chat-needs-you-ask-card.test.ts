// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { botItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import { botItemAnswerDraftShape } from '#shared/bots/items/bot-item-question-line-records'
import {
  botItemQuestionEvent,
  botItemQuestionView
} from '#shared/bots/items/bot-item-question-view'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useBotItemPendingComments } from '@/components/bots/items/comments/use-bot-item-pending-comments'
import {
  botItemOtherDraftsScope,
  useBotItemLineDrafts
} from '@/components/bots/items/questions/bot-item-other-drafts'
import { useBotItemQuestionSteps } from '@/components/bots/items/questions/use-bot-item-question-steps'
import type * as BotHosts from '@/lib/bot-hosts'

const callBotRpc = vi.hoisted(() => vi.fn(async () => ({ eventId: 'e9' })))
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc
}))

afterEach(() => {
  cleanup()
  callBotRpc.mockClear()
})

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve()
  }
}

it('sends a prose-only answer as an owner comment and clears its draft', async () => {
  const bot = makeTestBot()
  const asked = { actor: { kind: 'bot' as const, botId: bot.id, chatId: 'chat-home' }, at: 5 }
  const question = botItemQuestionView('e5', { text: 'What now?' }, false, asked)
  const item = makeTestBotItem(41, {
    owner: { botId: bot.id, name: bot.name },
    status: 'needs_you',
    question
  })
  const event = botItemQuestionEvent(item, question)
  const events = [event]
  const shape = botItemQuestionShape(event.data)
  const draftShape = botItemAnswerDraftShape(shape)
  const draftScope = botItemOtherDraftsScope(bot, item.uid, question.eventId)
  const { result } = renderHook(() => {
    const pending = useBotItemPendingComments(bot, item.uid, events)
    const sendLatest = useLatestHandler(((text, paths = [], ...rest) => {
      pending.send(text, paths, item.lastEventId, ...rest)
    }) satisfies Parameters<typeof useBotItemQuestionSteps>[3])
    const steps = useBotItemQuestionSteps(bot, item, events, sendLatest, pending.shown, true)
    const typed = useBotItemLineDrafts(draftScope, draftShape)
    return { steps, typed }
  })
  act(() => result.current.typed.setDraft(0, '  Later  '))
  expect(result.current.typed.drafts).toEqual(['  Later  '])
  const words = result.current.typed.drafts[0]!.trim()
  let accepted = false
  act(() => {
    const over = result.current.steps.fromBox(words, [], null)
    accepted = over === null
    if (accepted) {
      result.current.typed.dropLine(0)
    }
  })
  expect(accepted).toBe(true)
  await act(flush)
  expect(callBotRpc).toHaveBeenCalledWith(
    bot,
    'bots.items.owner.comment',
    expect.objectContaining({ botId: bot.id, item: item.uid, text: 'Later' })
  )
  expect(result.current.typed.drafts).toEqual([''])
})
