// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'
import { botItemQuestionShape } from '../../../../../shared/bots/bot-item-ask'
import {
  readBotItemOtherDrafts,
  writeBotItemOtherDrafts
} from '../../../../../shared/bots/bot-item-other-drafts'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { readNativeChatDraftCache } from '../../native-chat/drafts/native-chat-draft-views'
import { BotItemActivityList } from './BotItemActivityList'
import { botItemOtherDraftsScope } from './bot-item-other-drafts'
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
const NO_ACTIONS = { send: () => {}, edit: () => {}, restore: () => true, type: () => {} }

/** The item's Activity with the real question hooks, so its card steps and holds as in the app. */
function Activity({
  item,
  events,
  sent
}: {
  item: BotItem
  events: BotItemEvent[]
  sent?: string[]
}): React.JSX.Element {
  const steps = useBotItemQuestionSteps(
    fixtureCos,
    item,
    events,
    (text) => void sent?.push(text),
    [],
    true
  )
  return (
    <TooltipProvider>
      <BotItemActivityList
        bot={fixtureCos}
        item={item}
        events={events}
        quickReplies={{
          ...NO_ACTIONS,
          send: steps.quick,
          steps: steps.steps,
          sent: steps.sent
        }}
      />
    </TooltipProvider>
  )
}

it('reads a draft by its question, whatever order the ask lists them in', () => {
  const shape = botItemQuestionShape(askOf('q1', ['Region?', 'Ship now?'], 1).data)
  const stored = writeBotItemOtherDrafts(shape, ['', 'after the review'])
  expect(readBotItemOtherDrafts(shape, stored)).toEqual(['', 'after the review'])
  const reordered = botItemQuestionShape(askOf('q9', ['Ship now?', 'Region?'], 1).data)
  expect(readBotItemOtherDrafts(reordered, stored)).toEqual(['after the review', ''])
  expect(writeBotItemOtherDrafts(shape, ['', '  '])).toBe('')
})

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

  render(<Activity item={asking('c2')} events={[old, live]} />)
  const kept = screen.getByRole('button', { name: /Read it twice/ })
  expect(kept.textContent).toContain('not sent yet')
  fireEvent.click(kept)
  expect(screen.queryByText(/Read it twice/)).toBeNull()
  expect(readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'c1'))).toBe('')
  // The words went to the box, not into the ask that waits now.
  expect(field().value).toBe('')
  expect(readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'c2'))).toBe('')
})

it('sends the typed words once, then has no draft left to hand back', () => {
  const asked = askOf('d1', ['Did you read this?'], 1)
  const item = asking('d1')
  const posted: string[] = []
  const first = render(<Activity item={item} events={[asked]} sent={posted} />)
  fireEvent.change(field(), { target: { value: 'Read it twice' } })
  fireEvent.keyDown(field(), { key: 'Enter' })
  expect(posted).toEqual(['Read it twice'])
  expect(readNativeChatDraftCache(botItemOtherDraftsScope(fixtureCos, 'uid-1', 'd1'))).toBe('')
  first.unmount()

  render(<Activity item={item} events={[asked]} sent={posted} />)
  expect(field().value).toBe('')
  expect(posted).toEqual(['Read it twice'])
})
