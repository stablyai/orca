// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemHeldAnswer } from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { botItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { readNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import { BotItemActivityList } from './BotItemActivityList'
import { botItemOtherDraftsScope, readBotItemOtherDrafts } from './bot-item-other-drafts'
import { botItemSkippedLinesScope, readBotItemSkippedLines } from './use-bot-item-skipped-lines'
import { useBotItemQuestionSteps } from './use-bot-item-question-steps'

afterEach(cleanup)

Element.prototype.scrollIntoView ??= () => {}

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
const asking = (askId: string): BotItem =>
  makeTestBotItem(1, {
    status: 'needs_you',
    question: { eventId: askId, text: askId }
  })
const field = (): HTMLTextAreaElement =>
  screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Other answer' })
const NO_ACTIONS = { send: () => {}, edit: () => {}, type: () => {} }
type Restore = (answer: BotItemHeldAnswer, plain?: boolean) => boolean
const restored: Restore = () => true
type QuestionSteps = ReturnType<typeof useBotItemQuestionSteps>
const box: { send?: QuestionSteps['fromBox'] } = {}

/** The item's Activity with the real question hooks, so its card steps and holds as in the app. */
function Activity({
  item,
  events,
  restore = restored
}: {
  item: BotItem
  events: BotItemEvent[]
  restore?: Restore
}): React.JSX.Element {
  const steps = useBotItemQuestionSteps(fixtureCos, item, events, () => {}, [], true)
  box.send = steps.fromBox
  return (
    <TooltipProvider>
      <BotItemActivityList
        bot={fixtureCos}
        item={item}
        events={events}
        quickReplies={{
          ...NO_ACTIONS,
          restore,
          send: steps.quick,
          steps: steps.steps,
          sent: steps.sent,
          otherDraftsScope: (askId) => botItemOtherDraftsScope(fixtureCos, item.uid, askId)
        }}
      />
    </TooltipProvider>
  )
}

it('keeps the words typed in Other… when the item is left and opened again', () => {
  const asked = askOf('a1', ['Did you read this?'], 1)
  const item = asking('a1')
  const first = render(<Activity item={item} events={[asked]} />)
  fireEvent.change(field(), { target: { value: 'Read it twice; see the notes' } })
  first.unmount()

  render(<Activity item={item} events={[asked]} />)
  expect(field().value).toBe('Read it twice; see the notes')
})

it('keeps them on their own line when several questions are asked', () => {
  const asked = askOf('b1', ['Region?', 'Ship now?'], 1)
  const item = asking('b1')
  const first = render(<Activity item={item} events={[asked]} />)
  fireEvent.change(field(), { target: { value: 'EU only' } })
  first.unmount()

  render(<Activity item={item} events={[asked]} />)
  expect(field().value).toBe('EU only')
  const shape = botItemQuestionShape(asked.data)
  const stored = readBotItemOtherDrafts(
    shape,
    readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'b1'))
  )
  expect(stored).toEqual(['EU only', ''])
})

it('shows the words as unsent once a newer question replaces the ask, and hands them to the box', () => {
  const old = askOf('c1', ['Did you read this?'], 1)
  const live = askOf('c2', ['Roll out everywhere?'], 2)
  render(<Activity item={asking('c1')} events={[old]} />)
  fireEvent.change(field(), { target: { value: 'Read it twice' } })
  cleanup()

  const restore = vi.fn<Restore>(restored)
  render(<Activity item={asking('c2')} events={[old, live]} restore={restore} />)
  const kept = screen.getByRole('button', { name: /Read it twice/ })
  expect(kept.textContent).toContain('not sent yet')
  fireEvent.click(kept)
  expect(restore).toHaveBeenCalledOnce()
  expect(restore).toHaveBeenCalledWith({ words: 'Read it twice', images: [], skills: [] }, true)
  expect(screen.queryByText(/Read it twice/)).toBeNull()
  expect(readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'c1'))).toBe('')
  // The words went to the box, not into the ask that waits now.
  expect(field().value).toBe('')
  expect(readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'c2'))).toBe('')
})

it('hands a changed held answer to the box once, its seeded Other… words with it', () => {
  const old = askOf('d1', ['Region?', 'Ship now?'], 1)
  const live = askOf('d2', ['Roll out everywhere?'], 2)
  render(<Activity item={asking('d1')} events={[old]} />)
  fireEvent.change(field(), { target: { value: 'EU only' } })
  fireEvent.keyDown(field(), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: /EU only\. Change answer/ }))
  expect(field().value).toBe('EU only')
  cleanup()

  const restore = vi.fn<Restore>(restored)
  render(<Activity item={asking('d2')} events={[old, live]} restore={restore} />)
  fireEvent.click(screen.getByRole('button', { name: /EU only/ }))
  expect(restore).toHaveBeenCalledOnce()
  expect(restore.mock.calls[0]?.[0].words.match(/EU only/g)).toHaveLength(1)
  expect(screen.queryByText(/not sent yet/)).toBeNull()
  expect(readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'd1'))).toBe('')
})

it('keeps Other… words edited after Change open on their line when the item is opened again', () => {
  const asked = askOf('e1', ['Region?', 'Ship now?'], 1)
  const item = asking('e1')
  const first = render(<Activity item={item} events={[asked]} />)
  fireEvent.change(field(), { target: { value: 'EU only' } })
  fireEvent.keyDown(field(), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: /EU only\. Change answer/ }))
  fireEvent.change(field(), { target: { value: 'EU only revised' } })
  first.unmount()

  render(<Activity item={item} events={[asked]} />)
  expect(field().value).toBe('EU only revised')
  expect(screen.queryByRole('button', { name: /Change answer/ })).toBeNull()
})

it('keeps a line reopened past a remount open while its words are typed back to its pick', () => {
  const asked = askOf('h1', ['Region?', 'Ship now?'], 1)
  const item = asking('h1')
  const first = render(<Activity item={item} events={[asked]} />)
  fireEvent.change(field(), { target: { value: 'EU only' } })
  fireEvent.keyDown(field(), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: /EU only\. Change answer/ }))
  fireEvent.change(field(), { target: { value: 'EU only revised' } })
  first.unmount()

  render(<Activity item={item} events={[asked]} />)
  field().focus()
  fireEvent.change(field(), { target: { value: 'EU only' } })
  expect(field().value).toBe('EU only')
  expect(document.activeElement).toBe(field())
  expect(screen.queryByRole('button', { name: /Change answer/ })).toBeNull()
  fireEvent.change(field(), { target: { value: '' } })
  expect(document.activeElement).toBe(field())
  expect(screen.queryByRole('button', { name: /Change answer/ })).toBeNull()
})

it('hands Other… words edited after Change to the box once, in place of the held answer', () => {
  const old = askOf('f1', ['Region?', 'Ship now?'], 1)
  const live = askOf('f2', ['Roll out everywhere?'], 2)
  render(<Activity item={asking('f1')} events={[old]} />)
  fireEvent.change(field(), { target: { value: 'EU only' } })
  fireEvent.keyDown(field(), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: /EU only\. Change answer/ }))
  fireEvent.change(field(), { target: { value: 'EU only revised' } })
  cleanup()

  const restore = vi.fn<Restore>(restored)
  render(<Activity item={asking('f2')} events={[old, live]} restore={restore} />)
  fireEvent.click(screen.getByRole('button', { name: /EU only revised/ }))
  expect(restore).toHaveBeenCalledOnce()
  const words = restore.mock.calls[0]?.[0].words ?? ''
  expect(words).toContain('EU only revised')
  expect(words.match(/EU only/g)).toHaveLength(1)
  expect(screen.queryByText(/not sent yet/)).toBeNull()
  expect(readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'f1'))).toBe('')
})

it('drops the Other… words of a line the box answers, so Change shows the box answer', () => {
  render(<Activity item={asking('g1')} events={[askOf('g1', ['Region?', 'Ship now?'], 1)]} />)
  fireEvent.change(field(), { target: { value: 'foo' } })
  act(() => void box.send?.('bar', [], 'g1:0'))
  fireEvent.click(screen.getByRole('button', { name: /bar\. Change answer/ }))
  expect(field().value).toBe('bar')
})

it('keeps a skipped question folded across unmount and remount instead of reopening it', () => {
  const asked = askOf('s1', ['Region?', 'Rollout?', 'Ship now?'], 1)
  const item = asking('s1')
  const first = render(<Activity item={item} events={[asked]} />)
  fireEvent.click(screen.getByRole('button', { name: /Yes/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Skip this question' }))
  fireEvent.click(screen.getByRole('button', { name: /No/ }))
  expect(screen.getByText('2 answered, 1 skipped')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Skip this question' })).toBeNull()
  first.unmount()

  render(<Activity item={item} events={[asked]} />)
  expect(screen.getByText('2 answered, 1 skipped')).toBeTruthy()
  expect(screen.queryByText('2 of 3 answered')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Skip this question' })).toBeNull()
  const shape = botItemQuestionShape(asked.data)
  expect(
    readBotItemSkippedLines(
      shape,
      readNativeChatDraftCache(botItemSkippedLinesScope(fixtureCos, item.uid, 's1'))
    )
  ).toEqual([false, true, false])
})

it('places the caret at the end of the custom answer when clicking Change', () => {
  const asked = askOf('caret1', ['Region?', 'Ship now?'], 1)
  render(<Activity item={asking('caret1')} events={[asked]} />)
  fireEvent.change(field(), { target: { value: 'EU only' } })
  fireEvent.keyDown(field(), { key: 'Enter' })
  // Happy-dom initializes newly mounted textarea selection to value.length; Chromium starts at 0.
  const origFocus = HTMLTextAreaElement.prototype.focus
  const focusSpy = vi.spyOn(HTMLTextAreaElement.prototype, 'focus').mockImplementation(function (
    this: HTMLTextAreaElement,
    options?: FocusOptions
  ) {
    this.setSelectionRange(0, 0)
    origFocus.call(this, options)
  })
  try {
    fireEvent.click(screen.getByRole('button', { name: /EU only\. Change answer/ }))
  } finally {
    focusSpy.mockRestore()
  }
  const other = field()
  expect(document.activeElement).toBe(other)
  expect(other.value).toBe('EU only')
  expect(other.selectionStart).toBe('EU only'.length)
  expect(other.selectionEnd).toBe('EU only'.length)
})
