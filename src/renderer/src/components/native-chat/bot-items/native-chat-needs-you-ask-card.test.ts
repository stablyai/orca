// @vitest-environment happy-dom
import { createElement, type ReactNode } from 'react'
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
import { BotItemOfflineContext } from '@/components/bots/items/bot-item-offline-context'
import { useBotItemPendingComments } from '@/components/bots/items/comments/use-bot-item-pending-comments'
import {
  botItemOtherDraftsScope,
  useBotItemLineDrafts
} from '@/components/bots/items/questions/bot-item-other-drafts'
import { botItemProseAnswerSend } from '@/components/bots/items/questions/bot-item-answer-sent'
import { useBotItemQuestionSteps } from '@/components/bots/items/questions/use-bot-item-question-steps'
import type * as BotHosts from '@/lib/bot-hosts'

const callBotRpc = vi.hoisted(() =>
  vi.fn(async (_bot: unknown, _method: string, _params?: Record<string, unknown>) => ({
    eventId: 'e9'
  }))
)
vi.mock('@/lib/bot-hosts', async (importOriginal) => ({
  ...(await importOriginal<typeof BotHosts>()),
  callBotRpc
}))
vi.mock('@/components/bots/hosts/bot-host-capability', () => ({ botHostTakes: () => true }))

afterEach(() => {
  cleanup()
  callBotRpc.mockClear()
})

const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) {
    await Promise.resolve()
  }
}

it('sends a prose-only answer with its question id and intent, then clears its draft', async () => {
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
    return { pending, sendLatest, steps, typed }
  })
  act(() => result.current.typed.setDraft(0, '  Later  '))
  expect(result.current.typed.drafts).toEqual(['  Later  '])
  const words = result.current.typed.drafts[0]!.trim()
  let accepted = false
  act(() => {
    const over = botItemProseAnswerSend(result.current.sendLatest, question, shape, words)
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
    expect.objectContaining({
      botId: bot.id,
      item: item.uid,
      text: 'Later',
      questionId: 'e5'
    })
  )
  expect(callBotRpc.mock.calls[0]?.[2]?.plain).toBeUndefined()
  expect(result.current.pending.shown.find((entry) => entry.intent?.askId === 'e5')).toMatchObject({
    questionId: 'e5',
    origin: 'e5',
    intent: { askId: 'e5' }
  })
  expect(result.current.typed.drafts).toEqual([''])
})

it('holds multi-question picks while the host is offline and sends them once online', async () => {
  const bot = makeTestBot()
  const asked = { actor: { kind: 'bot' as const, botId: bot.id, chatId: 'chat-home' }, at: 5 }
  const question = botItemQuestionView(
    'e5',
    {
      text: 'Two questions',
      ask: {
        questions: [
          { prompt: 'Which hall?', options: [{ label: 'North' }, { label: 'South' }] },
          { prompt: 'Which days?', options: [{ label: 'Mon' }, { label: 'Tue' }] }
        ]
      }
    },
    false,
    asked
  )
  const item = makeTestBotItem(42, {
    owner: { botId: bot.id, name: bot.name },
    status: 'needs_you',
    question
  })
  const event = botItemQuestionEvent(item, question)
  const events = [event]
  let offline = true
  const wrapper = ({ children }: { children: ReactNode }): React.JSX.Element =>
    createElement(BotItemOfflineContext.Provider, { value: offline }, children)
  const { result, rerender } = renderHook(
    () => {
      const pending = useBotItemPendingComments(bot, item.uid, events)
      const sendLatest = useLatestHandler(((text, paths = [], ...rest) => {
        pending.send(text, paths, item.lastEventId, ...rest)
      }) satisfies Parameters<typeof useBotItemQuestionSteps>[3])
      const steps = useBotItemQuestionSteps(bot, item, events, sendLatest, pending.shown, true)
      return { steps }
    },
    { wrapper }
  )
  act(() => {
    expect(result.current.steps.steps!.pick(0, 'North')).toBeNull()
  })
  act(() => {
    expect(result.current.steps.steps!.pick(1, 'Mon')).toBeNull()
  })
  await act(flush)
  expect(callBotRpc).not.toHaveBeenCalled()
  expect(result.current.steps.steps?.picks.map(Boolean)).toEqual([true, true])
  offline = false
  rerender()
  act(() => {
    expect(result.current.steps.steps?.send()).toBe('sent')
  })
  await act(flush)
  expect(callBotRpc).toHaveBeenCalledWith(
    bot,
    'bots.items.owner.comment',
    expect.objectContaining({ botId: bot.id, item: item.uid, questionId: 'e5' })
  )
})
