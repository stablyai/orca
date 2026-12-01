// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import {
  botItemHeldAnswer,
  writeBotItemHeldAnswers
} from '../../../../../shared/bots/bot-item-held-answers'
import { botItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import { writeNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import { BotItemActivityList } from './BotItemActivityList'
import { botItemHeldAnswersScope } from './bot-item-held-answers'
import { useBotItemQuestionSteps } from './use-bot-item-question-steps'

// A body's height follows its text, as a cut would measure it: long text would overflow 8 lines, a reply would not.
const sizes = ['scrollHeight', 'clientHeight'] as const
const saved = sizes.map((key) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, key))
function tall(node: HTMLElement): number {
  return (node.textContent?.length ?? 0) > 100 ? 400 : 20
}
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return tall(this)
    }
  })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return Math.min(tall(this), 152)
    }
  })
})
afterAll(() => {
  sizes.forEach((key, index) => {
    const descriptor = saved[index]
    if (descriptor) {
      Object.defineProperty(HTMLElement.prototype, key, descriptor)
    }
  })
})
afterEach(cleanup)

const ask = (id: string, at: number): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
  data: { text: `Question ${id}?\n${'Context line.\n'.repeat(20)}` },
  at
})
const reply = (id: string, to: string, at: number): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'owner' },
  data: { text: `Answer to ${to}`, answers: to },
  at
})
const asking = (eventId: string | null): BotItem =>
  makeTestBotItem(1, {
    status: eventId ? 'waiting' : 'working',
    question: eventId ? { eventId, text: `Question ${eventId}?` } : null
  })

function Activity({ item, events }: { item: BotItem; events: BotItemEvent[] }): React.JSX.Element {
  return (
    <TooltipProvider>
      <BotItemActivityList bot={fixtureCos} item={item} events={events} />
    </TooltipProvider>
  )
}

const toggles = (): HTMLElement[] => screen.queryAllByRole('button', { name: /^Show (more|less)$/ })
const shownWhole = (id: string): boolean => {
  const card = document.querySelector<HTMLElement>(`[data-bot-item-comment-id="${id}"]`)!
  return card.textContent!.split('Context line.').length - 1 === 20
}

it('shows a long question and a long comment whole, with no Show more or Show less', () => {
  const first = ask('q1', 1)
  const long: BotItemEvent = {
    id: 'c1',
    kind: 'commented',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
    data: { text: `A long note.\n${'Context line.\n'.repeat(20)}` },
    at: 0
  }
  const { rerender, unmount } = render(<Activity item={asking('q1')} events={[long, first]} />)
  expect(toggles()).toHaveLength(0)
  expect(shownWhole('c1')).toBe(true)
  expect(shownWhole('q1')).toBe(true)

  // Answered while shown, and opened again later: still whole, still nothing to fold.
  const answered = [long, first, reply('r1', 'q1', 2)]
  rerender(<Activity item={asking(null)} events={answered} />)
  expect(toggles()).toHaveLength(0)
  unmount()
  render(<Activity item={asking(null)} events={answered} />)
  expect(toggles()).toHaveLength(0)
  expect(shownWhole('c1')).toBe(true)
  // No cut is left on either body.
  for (const id of ['c1', 'q1']) {
    const card = document.querySelector(`[data-bot-item-comment-id="${id}"]`)!
    expect(card.querySelector('[class*="max-h-[152px]"]')).toBeNull()
  }
})

const askOf = (id: string, prompts: string[], at: number): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
  data: {
    text: id,
    ask: {
      questions: prompts.map((prompt) => ({ prompt, options: [{ label: 'Yes' }, { label: 'No' }] }))
    }
  },
  at
})
const NO_ACTIONS = {
  send: () => {},
  edit: () => {},
  restore: () => true,
  type: () => {},
  focus: () => {}
}
const replacedLabel = (): HTMLElement[] =>
  screen.queryAllByRole('button', { name: 'Replaced by a newer question' })

it('a replaced ask with answers held on it still reads replaced, and leads to the waiting ask', () => {
  Element.prototype.scrollIntoView ??= () => {}
  const old = askOf('q1', ['Which region?', 'Keep the old index?'], 1)
  const live = askOf('q2', ['Roll out everywhere?'], 2)
  const shape = botItemQuestionShape(old.data)
  writeNativeChatDraftCache(
    botItemHeldAnswersScope(fixtureCos, 'uid-1', 'q1'),
    writeBotItemHeldAnswers(shape, [botItemHeldAnswer('Yes'), botItemHeldAnswer('No')])
  )
  const item = makeTestBotItem(1, {
    status: 'needs_you',
    question: { eventId: 'q2', text: 'Roll out everywhere?' }
  })
  render(
    <TooltipProvider>
      <BotItemActivityList
        bot={fixtureCos}
        item={item}
        events={[old, live]}
        quickReplies={NO_ACTIONS}
      />
    </TooltipProvider>
  )
  // The held answers still show, to recover, under the replaced label.
  expect(screen.getAllByText(/not sent yet/)).toHaveLength(2)
  expect(replacedLabel()).toHaveLength(1)
  fireEvent.click(replacedLabel()[0]!)
  expect(document.activeElement?.getAttribute('data-bot-item-comment-id')).toBe('q2')
})

it('a replaced ask leads nowhere once no ask waits, even with a Needs you move in the Activity', () => {
  const old = askOf('q1', ['Which region?', 'Keep the old index?'], 1)
  const live = askOf('q2', ['Roll out everywhere?'], 2)
  const moved: BotItemEvent = {
    id: 's1',
    kind: 'status',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
    data: { from: 'working', to: 'needs_you' },
    at: 4
  }
  const events = [old, live, reply('r2', 'q2', 3), moved]
  render(
    <Activity item={makeTestBotItem(1, { status: 'needs_you', question: null })} events={events} />
  )
  expect(screen.getByText('Replaced by a newer question')).toBeTruthy()
  expect(replacedLabel()).toHaveLength(0)
})

it('words sent from the box with picks on several questions show once, as a comment quoting none', () => {
  const asked = askOf('q1', ['Build B?', 'Also later?'], 1)
  const waiting = makeTestBotItem(1, {
    status: 'needs_you',
    question: { eventId: 'q1', text: 'q1' }
  })
  const posted: BotItemEvent[] = []
  const { result } = renderHook(() =>
    useBotItemQuestionSteps(
      fixtureCos,
      waiting,
      [asked],
      (text, _paths, questionId, plain) =>
        void posted.push({
          id: 'r1',
          kind: 'commented',
          actor: { kind: 'owner' },
          data: {
            text,
            ...(questionId ? { answers: questionId } : {}),
            ...(plain ? { plain } : {})
          },
          at: 2
        }),
      []
    )
  )
  act(() => result.current.steps!.pick(0, 'Yes'))
  // The box's × closed, so it names no line: the pick goes with the words, in one comment.
  act(() => void result.current.fromBox('what is the later part', [], null))
  expect(posted).toHaveLength(1)
  render(<Activity item={makeTestBotItem(1, { status: 'working' })} events={[asked, ...posted]} />)
  const own = document.querySelector<HTMLElement>('[data-bot-item-comment-id="r1"]')!
  expect(own.textContent).toContain('what is the later part')
  // The picks read on the ask's lines alone, and the comment replies to no single question.
  expect(own.textContent).not.toMatch(/Build B\?|Also later\?/)
  expect(screen.queryAllByRole('button', { name: /^Replying to/ })).toHaveLength(0)
  expect(screen.getAllByText(/Build B\?/)).toHaveLength(1)
})

it("shows an open ask's long context whole over its reply rows", () => {
  const asked: BotItemEvent = {
    ...askOf('q1', ['Merge it now?'], 1),
    data: {
      text: 'q1',
      ask: {
        context: `Why it waits.\n${'Context line.\n'.repeat(20)}`,
        questions: [{ prompt: 'Merge it now?', options: [{ label: 'Yes' }, { label: 'No' }] }]
      }
    }
  }
  render(
    <TooltipProvider>
      <BotItemActivityList
        bot={fixtureCos}
        item={makeTestBotItem(1, {
          status: 'needs_you',
          question: { eventId: 'q1', text: 'Merge it now?' }
        })}
        events={[asked]}
        quickReplies={NO_ACTIONS}
      />
    </TooltipProvider>
  )
  expect(toggles()).toHaveLength(0)
  expect(shownWhole('q1')).toBe(true)
  const card = document.querySelector('[data-bot-item-comment-id="q1"]')!
  expect(card.querySelector('.line-clamp-2')).toBeNull()
})

it('opens an answered ask whole from its answer line, with no Show more', () => {
  const asked: BotItemEvent = {
    ...askOf('q1', ['Merge it now?'], 1),
    data: {
      text: 'q1',
      ask: {
        context: `Why it waited.\n${'Context line.\n'.repeat(20)}`,
        questions: [{ prompt: 'Merge it now?', options: [{ label: 'Yes' }, { label: 'No' }] }]
      }
    }
  }
  render(<Activity item={asking(null)} events={[asked, reply('r1', 'q1', 2)]} />)
  fireEvent.click(screen.getByRole('button', { name: /^Answered/ }))
  expect(toggles()).toHaveLength(0)
  expect(shownWhole('q1')).toBe(true)
  const card = document.querySelector('[data-bot-item-comment-id="q1"]')!
  expect(card.querySelector('[class*="max-h-[152px]"]')).toBeNull()
})
