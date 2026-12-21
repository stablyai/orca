// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemHeldAnswer } from '../../../../../shared/bots/bot-item-held-answers'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { botItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { readNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import { BotItemActivityList } from './BotItemActivityList'
import { botItemOtherDraftsScope, readBotItemLineDrafts } from './bot-item-other-drafts'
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
const severalOf = (id: string, prompt: string, labels: string[]): BotItemEvent => ({
  ...askOf(id, [prompt], 1),
  data: {
    text: id,
    ask: { questions: [{ prompt, multi: true, options: labels.map((label) => ({ label })) }] }
  }
})
/** 'Which regions?' (pick several: EU, Asia), then 'Ship now?'. */
const regionsThenShipOf = (id: string): BotItemEvent => ({
  ...askOf(id, [], 1),
  data: {
    text: id,
    ask: {
      questions: [
        { prompt: 'Which regions?', multi: true, options: [{ label: 'EU' }, { label: 'Asia' }] },
        { prompt: 'Ship now?', options: [{ label: 'Yes' }] }
      ]
    }
  }
})
const checkedOptions = (): string[] =>
  screen.queryAllByRole('button', { pressed: true }).map((row) => row.textContent ?? '')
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
  const stored = readBotItemLineDrafts(
    shape,
    readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'b1'))
  )
  expect(stored.map((line) => line.words)).toEqual(['EU only', ''])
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

it('keeps the checked options when the item is left and opened again', () => {
  const asked = severalOf('i1', 'Which regions?', ['Europe', 'Asia', 'Africa'])
  const item = asking('i1')
  const first = render(<Activity item={item} events={[asked]} />)
  fireEvent.click(screen.getByRole('button', { name: /Europe/ }))
  fireEvent.click(screen.getByRole('button', { name: /Africa/ }))
  first.unmount()

  render(<Activity item={item} events={[asked]} />)
  expect(checkedOptions()).toEqual([
    expect.stringContaining('Europe'),
    expect.stringContaining('Africa')
  ])
})

it('keeps options checked and not yet confirmed when several questions are asked', () => {
  const asked = regionsThenShipOf('j1')
  const item = asking('j1')
  const first = render(<Activity item={item} events={[asked]} />)
  fireEvent.click(screen.getByRole('button', { name: /EU/ }))
  first.unmount()

  render(<Activity item={item} events={[asked]} />)
  expect(checkedOptions()).toEqual([expect.stringContaining('EU')])
})

it('keeps no draft for options checked and unchecked again when several questions are asked', () => {
  render(<Activity item={asking('k1')} events={[regionsThenShipOf('k1')]} />)
  fireEvent.click(screen.getByRole('button', { name: /EU/ }))
  fireEvent.click(screen.getByRole('button', { name: /EU/ }))
  expect(checkedOptions()).toEqual([])
  expect(readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'k1'))).toBe('')
})

it('keeps a picked line reopened with its checks changed when the item is opened again', () => {
  const asked = regionsThenShipOf('l1')
  const item = asking('l1')
  const first = render(<Activity item={item} events={[asked]} />)
  fireEvent.click(screen.getByRole('button', { name: /EU/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  fireEvent.click(screen.getByRole('button', { name: /EU\. Change answer/ }))
  fireEvent.click(screen.getByRole('button', { name: /Asia/ }))
  first.unmount()

  render(<Activity item={item} events={[asked]} />)
  expect(checkedOptions()).toEqual([expect.stringContaining('EU'), expect.stringContaining('Asia')])
})

it('drops the Other… words of a line the box answers, so Change shows the box answer', () => {
  render(<Activity item={asking('g1')} events={[askOf('g1', ['Region?', 'Ship now?'], 1)]} />)
  fireEvent.change(field(), { target: { value: 'foo' } })
  act(() => void box.send?.('bar', [], 'g1:0'))
  fireEvent.click(screen.getByRole('button', { name: /bar\. Change answer/ }))
  expect(field().value).toBe('bar')
})

it('shows checked options as unsent once a newer question replaces the ask, and hands them to the box', () => {
  const old = severalOf('m1', 'Which regions?', ['Europe', 'Asia', 'Africa'])
  const live = askOf('m2', ['Roll out everywhere?'], 2)
  render(<Activity item={asking('m1')} events={[old]} />)
  fireEvent.click(screen.getByRole('button', { name: /Europe/ }))
  fireEvent.click(screen.getByRole('button', { name: /Africa/ }))
  cleanup()

  const restore = vi.fn<Restore>(restored)
  render(<Activity item={asking('m2')} events={[old, live]} restore={restore} />)
  fireEvent.click(screen.getByRole('button', { name: /Europe, Africa/ }))
  expect(restore).toHaveBeenCalledWith({ words: 'Europe, Africa', images: [], skills: [] }, true)
  expect(readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'm1'))).toBe('')
})

it('hands checks changed after Change to the box once, in place of the held answer', () => {
  const old = regionsThenShipOf('n1')
  const live = askOf('n2', ['Roll out everywhere?'], 2)
  render(<Activity item={asking('n1')} events={[old]} />)
  fireEvent.click(screen.getByRole('button', { name: /EU/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  fireEvent.click(screen.getByRole('button', { name: /EU\. Change answer/ }))
  fireEvent.click(screen.getByRole('button', { name: /Asia/ }))
  cleanup()

  const restore = vi.fn<Restore>(restored)
  render(<Activity item={asking('n2')} events={[old, live]} restore={restore} />)
  fireEvent.click(screen.getByRole('button', { name: /EU, Asia/ }))
  expect(restore).toHaveBeenCalledOnce()
  expect(restore.mock.calls[0]?.[0].words).toContain('EU, Asia')
  expect(screen.queryByText(/not sent yet/)).toBeNull()
  expect(readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'n1'))).toBe('')
})

it('steps back across held and skipped lines while preserving drafts, ignores ArrowLeft in Other…, and reopens folded rows on click', () => {
  const asked = askOf('o1', ['Region?', 'Ship now?', 'Deploy today?'], 1)
  render(<Activity item={asking('o1')} events={[asked]} />)
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Skip this question' }))
  fireEvent.click(screen.getByRole('button', { name: /Yes/ }))
  expect(screen.getByText('Deploy today?')).toBeTruthy()

  fireEvent.change(field(), { target: { value: 'after checks' } })
  // ArrowLeft inside Other… stays in the text input instead of stepping back.
  fireEvent.keyDown(field(), { key: 'ArrowLeft' })
  expect(screen.getByText('Deploy today?')).toBeTruthy()
  expect(field().value).toBe('after checks')

  // ArrowLeft on a quick-reply choice button holds Q2's draft and reopens Q1.
  fireEvent.keyDown(
    within(screen.getByRole('group', { name: 'Deploy today?' })).getByRole('button', {
      name: /Yes/
    }),
    { key: 'ArrowLeft' }
  )
  expect(screen.getByText('Ship now?')).toBeTruthy()
  expect(
    within(screen.getByRole('group', { name: 'Ship now?' }))
      .getByRole('button', { name: /Yes/ })
      .getAttribute('aria-pressed')
  ).toBe('true')
  expect(screen.getByRole('button', { name: /after checks\. Change answer/ })).toBeTruthy()

  // Back from reopened Q1 un-skips Q0 and keeps Q1 folded and Q2's held draft preserved.
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(screen.getByText('Region?')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
  expect(screen.getByRole('button', { name: /after checks\. Change answer/ })).toBeTruthy()

  // Clicking a folded row directly reopens that question.
  fireEvent.click(screen.getByRole('button', { name: /Yes\. Change answer/ }))
  expect(screen.getByText('Ship now?')).toBeTruthy()
  expect(
    within(screen.getByRole('group', { name: 'Ship now?' }))
      .getByRole('button', { name: /Yes/ })
      .getAttribute('aria-pressed')
  ).toBe('true')
})
