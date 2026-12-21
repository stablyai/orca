// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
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

// A body's height follows its text, as a cut would measure it: long text overflows 3 lines (57px), short text fits.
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
      return this.className.includes('max-h-[57px]') ? Math.min(tall(this), 57) : tall(this)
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

const longPlain = (id: string, text: string, at = 0): BotItemEvent => ({
  id,
  kind: 'commented',
  actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
  data: { text },
  at
})

it('expands a clamped plain comment on keyboard focus-visible of a hidden link', () => {
  const long = longPlain(
    'c1',
    `Visible lead.\n${'Context line.\n'.repeat(20)}[Hidden link](https://example.invalid)`,
    1
  )
  const newer = longPlain('c2', 'Follow-up.', 2)
  render(<Activity item={asking(null)} events={[long, newer]} />)

  const longCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c1"]')!
  const clampBox = longCard.querySelector<HTMLElement>('[class*="max-h-[57px]"]')!
  const link = longCard.querySelector<HTMLAnchorElement>('a')!
  vi.spyOn(clampBox, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 57))
  vi.spyOn(link, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 95, 100, 19))
  vi.spyOn(link, 'matches').mockImplementation((selector) => selector === ':focus-visible')

  fireEvent.focus(link)
  expect(longCard.querySelector('[class*="max-h-[57px]"]')).toBeNull()
})

it('does not expand a clamped plain comment on keyboard focus-visible of a visible link', () => {
  const long = longPlain(
    'c1',
    `[Visible link](https://example.invalid)\n${'Context line.\n'.repeat(20)}`,
    1
  )
  const newer = longPlain('c2', 'Follow-up.', 2)
  render(<Activity item={asking(null)} events={[long, newer]} />)

  const longCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c1"]')!
  const clampBox = longCard.querySelector<HTMLElement>('[class*="max-h-[57px]"]')!
  const link = longCard.querySelector<HTMLAnchorElement>('a')!
  vi.spyOn(clampBox, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 57))
  vi.spyOn(link, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 10, 100, 19))
  vi.spyOn(link, 'matches').mockImplementation((selector) => selector === ':focus-visible')

  fireEvent.focus(link)
  expect(longCard.querySelector('[class*="max-h-[57px]"]')).toBeTruthy()
})

it('does not expand a clamped plain comment on mouse click of a visible link', () => {
  const long = longPlain(
    'c1',
    `[Visible link](https://example.invalid)\n${'Context line.\n'.repeat(20)}`,
    1
  )
  const newer = longPlain('c2', 'Follow-up.', 2)
  render(<Activity item={asking(null)} events={[long, newer]} />)

  const longCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c1"]')!
  const link = longCard.querySelector<HTMLAnchorElement>('a')!
  link.addEventListener('click', (event) => event.preventDefault())
  vi.spyOn(link, 'matches').mockReturnValue(false)

  fireEvent.mouseDown(link)
  fireEvent.focus(link)
  fireEvent.click(link)
  expect(longCard.querySelector('[class*="max-h-[57px]"]')).toBeTruthy()
})

it('shows the newest plain comment unclamped while older plain comments stay clamped', () => {
  const older = longPlain('c1', `Older lead.\n${'Context line.\n'.repeat(20)}`, 1)
  const latest = longPlain('c2', `Newest lead.\n${'Context line.\n'.repeat(20)}`, 2)
  const moved: BotItemEvent = {
    id: 's1',
    kind: 'status',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
    data: { from: 'planned', to: 'working' },
    at: 3
  }
  render(<Activity item={asking(null)} events={[older, latest, moved]} />)

  const olderCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c1"]')!
  const latestCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c2"]')!
  expect(olderCard.querySelector('[class*="max-h-[57px]"]')).toBeTruthy()
  expect(latestCard.querySelector('[class*="max-h-[57px]"]')).toBeNull()
  expect(toggles()).toHaveLength(1)
  expect(olderCard.contains(toggles()[0]!)).toBe(true)
  expect(shownWhole('c2')).toBe(true)
})

it('keeps the newest bot comment expanded after an owner reply', () => {
  const older = longPlain('c1', `Older lead.\n${'Context line.\n'.repeat(20)}`, 1)
  const latest = longPlain('c2', `Newest lead.\n${'Context line.\n'.repeat(20)}`, 2)
  const ownerReply: BotItemEvent = {
    id: 'o1',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'ok thanks' },
    at: 3
  }
  render(<Activity item={asking(null)} events={[older, latest, ownerReply]} />)

  const olderCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c1"]')!
  const latestCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c2"]')!
  expect(olderCard.querySelector('[class*="max-h-[57px]"]')).toBeTruthy()
  expect(latestCard.querySelector('[class*="max-h-[57px]"]')).toBeNull()
  expect(toggles()).toHaveLength(1)
  expect(olderCard.contains(toggles()[0]!)).toBe(true)
  expect(shownWhole('c2')).toBe(true)
})

it('does not let a pending or refused owner comment collapse the newest bot comment', () => {
  const older = longPlain('c1', `Older lead.\n${'Context line.\n'.repeat(20)}`, 1)
  const latest = longPlain('c2', `Newest lead.\n${'Context line.\n'.repeat(20)}`, 2)
  const pendingEvent: BotItemEvent = {
    id: 'pending:1',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'ok thanks' },
    at: 3
  }
  const view = (failed: boolean): React.JSX.Element => (
    <TooltipProvider>
      <BotItemActivityList
        bot={fixtureCos}
        item={asking(null)}
        events={[older, latest]}
        pending={{
          shown: [
            {
              event: pendingEvent,
              paths: [],
              after: 2,
              eventId: null,
              requestId: 'req-1',
              questionId: null,
              plain: true,
              failed
            }
          ],
          send: () => {},
          retry: () => {},
          discard: () => {}
        }}
      />
    </TooltipProvider>
  )

  const { rerender } = render(view(false))
  for (const failed of [false, true]) {
    if (failed) {
      rerender(view(true))
    }
    const olderCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c1"]')!
    const latestCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c2"]')!
    expect(olderCard.querySelector('[class*="max-h-[57px]"]')).toBeTruthy()
    expect(latestCard.querySelector('[class*="max-h-[57px]"]')).toBeNull()
    expect(toggles()).toHaveLength(1)
    expect(olderCard.contains(toggles()[0]!)).toBe(true)
    expect(shownWhole('c2')).toBe(true)
    if (failed) {
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    }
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
  otherDraftsScope: (askId: string) => `bot-item-other:test:${askId}`
}
const replacedLabel = (): HTMLElement[] =>
  screen.queryAllByRole('button', { name: 'Replaced by a newer question' })

it('shows a plain bot comment in full after an open ask', () => {
  const asked = askOf('q1', ['Who decides which request a worker belongs to?'], 1)
  const followUp = longPlain('c2', `Follow-up lead.\n${'Context line.\n'.repeat(20)}`, 2)
  const item = makeTestBotItem(1, {
    status: 'needs_you',
    question: { eventId: 'q1', text: 'Who decides which request a worker belongs to?' }
  })
  render(
    <TooltipProvider>
      <BotItemActivityList
        bot={fixtureCos}
        item={item}
        events={[asked, followUp]}
        quickReplies={NO_ACTIONS}
      />
    </TooltipProvider>
  )

  const askCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="q1"]')!
  const followUpCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c2"]')!
  expect(askCard.querySelector('[class*="max-h-[57px]"]')).toBeNull()
  expect(followUpCard.querySelector('[class*="max-h-[57px]"]')).toBeNull()
  expect(toggles()).toHaveLength(0)
  expect(shownWhole('c2')).toBe(true)
})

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

it('keeps an owner answer chronological under You and never shows it under the bot name', () => {
  const asked = askOf('q1', ['Approve the release plan?'], 1)
  const followUp: BotItemEvent = {
    id: 'c2',
    kind: 'commented',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
    data: { text: 'Uploaded the latest staging log.' },
    at: 2
  }
  const ownerAnswer: BotItemEvent = {
    id: 'r1',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'No, stop all work on this', answers: 'q1' },
    at: 3
  }
  const item = makeTestBotItem(1, {
    owner: { botId: fixtureCos.id, name: fixtureCos.name },
    status: 'working',
    question: null
  })
  render(<Activity item={item} events={[asked, followUp, ownerAnswer]} />)

  const cards = [...document.querySelectorAll<HTMLElement>('[data-bot-item-comment-id]')]
  expect(cards.map((node) => node.getAttribute('data-bot-item-comment-id'))).toEqual([
    'q1',
    'c2',
    'r1'
  ])
  const askCard = cards[0]!
  const answerCard = cards[2]!
  expect(askCard.textContent).toContain(fixtureCos.name)
  expect(askCard.querySelector('button[aria-expanded="false"]')?.textContent).toContain(
    'Approve the release plan?'
  )
  expect(askCard.querySelector('button[aria-expanded="false"]')?.textContent).not.toContain(
    'No, stop all work on this'
  )
  expect(answerCard.textContent).toContain('You')
  expect(answerCard.textContent).toContain('No, stop all work on this')
  expect(
    answerCard.querySelector('button[aria-label^="Replying to: Approve the release plan?"]')
  ).toBeTruthy()
})

it('shows a pending owner answer immediately under You while the host read is in flight', () => {
  const asked = askOf('q1', ['Have you scanned the QR?'], 1)
  const followUp: BotItemEvent = {
    id: 'c2',
    kind: 'commented',
    actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
    data: { text: 'Fresh QR generated.' },
    at: 2
  }
  const shape = botItemQuestionShape(asked.data)
  const pendingEvent: BotItemEvent = {
    id: 'pending:1',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Done' },
    at: 3
  }
  render(
    <TooltipProvider>
      <BotItemActivityList
        bot={fixtureCos}
        item={makeTestBotItem(1, {
          status: 'needs_you',
          question: { eventId: 'q1', text: 'Have you scanned the QR?' }
        })}
        events={[asked, followUp]}
        pending={{
          shown: [
            {
              event: pendingEvent,
              paths: [],
              after: 2,
              eventId: null,
              requestId: 'req-1',
              questionId: 'q1',
              plain: false,
              intent: { askId: 'q1', shape, answers: ['Done'] },
              failed: false
            }
          ],
          send: () => {},
          retry: () => {},
          discard: () => {}
        }}
        quickReplies={{
          ...NO_ACTIONS,
          sent: new Map([['q1', ['Done']]])
        }}
      />
    </TooltipProvider>
  )
  const cards = [...document.querySelectorAll<HTMLElement>('[data-bot-item-comment-id]')]
  expect(cards.map((node) => node.getAttribute('data-bot-item-comment-id'))).toEqual([
    'q1',
    'c2',
    'pending:1'
  ])
  expect(cards[2]!.textContent).toContain('You')
  expect(cards[2]!.textContent).toContain('Done')
})

it('folds a multi-question ask as answered count while keeping the owner reply card under You', () => {
  const asked = askOf('q1', ['Region?', 'Ship now?'], 1)
  const ownerAnswer: BotItemEvent = {
    id: 'r1',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Region? → Yes\nShip now? → No', answers: 'q1' },
    at: 2
  }
  render(<Activity item={asking(null)} events={[asked, ownerAnswer]} />)
  const askCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="q1"]')!
  const answerCard = document.querySelector<HTMLElement>('[data-bot-item-comment-id="r1"]')!
  expect(askCard.querySelector('button[aria-expanded="false"]')?.textContent).toContain(
    '2 of 2 answered'
  )
  expect(answerCard.textContent).toContain('You')
  expect(answerCard.textContent).toContain('Region? → Yes')
})

it('under last-reply, folds entries through the last owner comment and unclamps all newer bot comments', () => {
  const oldBot = longPlain('c1', `Old bot.\n${'Context line.\n'.repeat(20)}`, 1)
  const ownerReply: BotItemEvent = {
    id: 'o1',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Looks good' },
    at: 2
  }
  const newer1 = longPlain('c2', `Newer 1.\n${'Context line.\n'.repeat(20)}`, 3)
  const newer2 = longPlain('c3', `Newer 2.\n${'Context line.\n'.repeat(20)}`, 4)
  render(
    <TooltipProvider>
      <BotItemActivityList
        bot={fixtureCos}
        item={asking(null)}
        events={[oldBot, ownerReply, newer1, newer2]}
        initialScrollPosition="last-reply"
      />
    </TooltipProvider>
  )

  expect(screen.getByRole('button', { name: 'Show 2 earlier' })).toBeTruthy()
  expect(document.querySelector('[data-bot-item-comment-id="c1"]')).toBeNull()
  expect(document.querySelector('[data-bot-item-comment-id="o1"]')).toBeNull()
  const c2 = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c2"]')!
  const c3 = document.querySelector<HTMLElement>('[data-bot-item-comment-id="c3"]')!
  expect(c2.querySelector('[class*="max-h-[57px]"]')).toBeNull()
  expect(c3.querySelector('[class*="max-h-[57px]"]')).toBeNull()
  expect(toggles()).toHaveLength(0)
  expect(shownWhole('c2')).toBe(true)
  expect(shownWhole('c3')).toBe(true)
})

it('under last-reply, keeps earlier rows open after manual expand and auto-expands on quote jump', () => {
  Element.prototype.scrollIntoView ??= () => {}
  const asked = askOf('q1', ['Ship now?'], 1)
  const ownerReply = reply('r1', 'q1', 2)
  const after = longPlain('c2', `Follow-up.\n${'Context line.\n'.repeat(20)}`, 3)
  const newReply: BotItemEvent = {
    id: 'r2',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Another reply' },
    at: 4
  }
  const view = (events: BotItemEvent[]) => (
    <TooltipProvider>
      <BotItemActivityList
        bot={fixtureCos}
        item={asking(null)}
        events={events}
        initialScrollPosition="last-reply"
      />
    </TooltipProvider>
  )

  const { rerender } = render(view([asked, ownerReply, after]))
  expect(screen.getByRole('button', { name: 'Show 2 earlier' })).toBeTruthy()

  // Live owner reply must not re-fold or hide the previously visible comment.
  rerender(view([asked, ownerReply, after, newReply]))
  expect(screen.getByRole('button', { name: 'Show 2 earlier' })).toBeTruthy()
  expect(document.querySelector('[data-bot-item-comment-id="c2"]')).toBeTruthy()

  // Manual expand stays open on subsequent live updates.
  fireEvent.click(screen.getByRole('button', { name: 'Show 2 earlier' }))
  expect(document.querySelector('[data-bot-item-comment-id="q1"]')).toBeTruthy()
  rerender(
    view([asked, ownerReply, after, newReply, longPlain('c3', 'Yet another bot message.', 5)])
  )
  expect(screen.queryByRole('button', { name: /^Show \d+ earlier$/ })).toBeNull()
  expect(document.querySelector('[data-bot-item-comment-id="q1"]')).toBeTruthy()

  cleanup()

  // Quote jump targeting a folded question auto-expands earlier rows and focuses the card.
  const quoteReply: BotItemEvent = {
    id: 'r-quote',
    kind: 'commented',
    actor: { kind: 'owner' },
    data: { text: 'Following up on your answer', answers: 'q1' },
    at: 3
  }
  render(view([asked, ownerReply, quoteReply]))
  expect(document.querySelector('[data-bot-item-comment-id="q1"]')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^Replying to:/ }))
  expect(document.activeElement?.getAttribute('data-bot-item-comment-id')).toBe('q1')
})
