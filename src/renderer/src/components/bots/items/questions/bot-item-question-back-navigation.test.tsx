// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { writeNativeChatDraftCache } from '@/store/native-chat/drafts/native-chat-draft-views'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { botItemAskText } from '#shared/bots/items/bot-item-ask'
import type { BotItem, BotItemEvent } from '#shared/bots/items/bot-items'
import type { BotItemPendingComment } from '#shared/bots/items/bot-item-pending-comments'
import { fixtureCos } from '../../../../component-fixtures/fixture-bot-panel'
import { botItemCommentDraftScope } from '../comments/bot-item-comment-draft'
import { BotItemQuestionStep } from './BotItemQuestionStep'
import { botItemOtherDraftsScope, useBotItemLineDrafts } from './bot-item-other-drafts'
import {
  useBotItemQuestionSteps,
  type BotItemQuickReplyActions
} from './use-bot-item-question-steps'

afterEach(cleanup)

const NO_PENDING: readonly BotItemPendingComment[] = []

function makeAsk(
  id: string,
  prompts: readonly string[]
): { item: BotItem; events: BotItemEvent[] } {
  const ask = {
    questions: prompts.map((prompt) => ({ prompt, options: [{ label: 'Yes' }, { label: 'No' }] }))
  }
  const text = botItemAskText(ask)
  return {
    item: makeTestBotItem(1, {
      uid: `item-${id}`,
      status: 'needs_you',
      question: { eventId: id, text }
    }),
    events: [
      {
        id,
        kind: 'commented',
        actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-cos' },
        data: { text, ask },
        at: 1
      }
    ]
  }
}

function mountCard(id: string, prompts: readonly string[]) {
  const { item, events } = makeAsk(id, prompts)
  const posted: string[] = []
  let latest: ReturnType<typeof useBotItemQuestionSteps> | null = null
  const send = (text: string): void => {
    posted.push(text)
  }
  function Harness(): React.JSX.Element {
    const state = useBotItemQuestionSteps(fixtureCos, item, events, send, NO_PENDING, true)
    latest = state
    const steps = state.steps!
    const typed = useBotItemLineDrafts(
      botItemOtherDraftsScope(fixtureCos, item.uid, steps.askId),
      steps.shape
    )
    const actions: BotItemQuickReplyActions = {
      send: state.quick,
      edit: () => {},
      restore: () => true,
      type: () => {},
      steps,
      sent: state.sent,
      otherDraftsScope: (askId) => botItemOtherDraftsScope(fixtureCos, item.uid, askId)
    }
    return (
      <TooltipProvider>
        <div data-bot-item-pane="">
          <BotItemQuestionStep
            shape={steps.shape}
            answered={steps.shape.decisions.map(() => null)}
            steps={steps}
            actions={actions}
            drafts={typed.drafts}
            onDraftChange={typed.setDraft}
            checks={typed.checks}
            onChecksChange={typed.setChecks}
            onDropLine={typed.dropLine}
          />
        </div>
      </TooltipProvider>
    )
  }
  const view = render(<Harness />)
  return { view, posted, getLatest: () => latest! }
}

it('keeps the selected skipped question visible and bound after Back when an earlier question is open', () => {
  const run = mountCard('cr-5041586135', ['Region?', 'Ship now?', 'Run canary?', 'Deploy today?'])

  // Skip Q0 and Q1, answer Q2, leaving Q3 open.
  fireEvent.click(screen.getByRole('button', { name: 'Skip this question' }))
  fireEvent.click(screen.getByRole('button', { name: 'Skip this question' }))
  fireEvent.click(
    within(screen.getByRole('group', { name: 'Run canary?' })).getByRole('button', { name: /Yes/ })
  )
  expect(screen.getByRole('group', { name: 'Deploy today?' })).toBeTruthy()

  // Unskip Q0, then reopen Q2's held answer.
  fireEvent.click(screen.getByRole('button', { name: /Region: Skipped\. Change answer/ }))
  expect(screen.getByRole('group', { name: 'Region?' })).toBeTruthy()
  expect(run.getLatest().waitingLine?.line).toBe('Region?')

  fireEvent.click(screen.getByRole('button', { name: /Run canary: Yes\. Change answer/ }))
  expect(screen.getByRole('group', { name: 'Run canary?' })).toBeTruthy()
  expect(run.getLatest().steps?.reopened).toBe(2)

  // Back selects skipped Q1; card and empty comment box must both target Q1, not open Q0.
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(screen.getByRole('group', { name: 'Ship now?' })).toBeTruthy()
  expect(run.getLatest().waitingLine?.line).toBe('Ship now?')
  expect(run.getLatest().steps?.reopened).toBeNull()
  expect(run.getLatest().steps?.selected).toBe(1)
  expect(run.getLatest().steps?.skipped).toEqual([])
  expect(screen.getByRole('button', { name: /Run canary: Yes\. Change answer/ })).toBeTruthy()
  expect(run.posted).toEqual([])

  // Answering Q1 clears selection and returns card and comment box to Q0.
  fireEvent.click(
    within(screen.getByRole('group', { name: 'Ship now?' })).getByRole('button', { name: /No/ })
  )
  expect(screen.getByRole('group', { name: 'Region?' })).toBeTruthy()
  expect(run.getLatest().waitingLine?.line).toBe('Region?')
  expect(run.getLatest().steps?.selected).toBeNull()
  expect(run.posted).toEqual([])

  // Reopening Q1 via its folded row, skipping it, and clicking its folded row keeps Q1 shown until skipped again.
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Ship now: No\. Change answer/ }))
  expect(screen.getByRole('group', { name: 'Ship now?' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Skip this question' }))
  expect(screen.getByRole('group', { name: 'Region?' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Ship now: Skipped\. Change answer/ }))
  expect(screen.getByRole('group', { name: 'Ship now?' })).toBeTruthy()
  expect(run.getLatest().waitingLine?.line).toBe('Ship now?')
  expect(run.getLatest().steps?.selected).toBe(1)
  fireEvent.click(screen.getByRole('button', { name: 'Skip this question' }))
  expect(screen.getByRole('group', { name: 'Region?' })).toBeTruthy()
  expect(run.getLatest().waitingLine?.line).toBe('Region?')
  expect(run.getLatest().steps?.selected).toBeNull()
})

it('preserves drafts when stepping back, ignores ArrowLeft in Other…, and reopens folded rows on click', () => {
  const run = mountCard('back-drafts', ['Region?', 'Ship now?', 'Deploy today?'])
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Skip this question' }))
  fireEvent.click(
    within(screen.getByRole('group', { name: 'Ship now?' })).getByRole('button', { name: /Yes/ })
  )
  expect(screen.getByRole('group', { name: 'Deploy today?' })).toBeTruthy()

  const otherField = run.view.container.querySelector('textarea')!
  fireEvent.change(otherField, { target: { value: 'after checks' } })
  // ArrowLeft inside Other… stays in the text input instead of stepping back.
  fireEvent.keyDown(otherField, { key: 'ArrowLeft' })
  expect(screen.getByRole('group', { name: 'Deploy today?' })).toBeTruthy()
  expect(otherField.value).toBe('after checks')

  // ArrowLeft on a quick-reply choice button holds Q2's draft and reopens Q1.
  fireEvent.keyDown(
    within(screen.getByRole('group', { name: 'Deploy today?' })).getByRole('button', {
      name: /Yes/
    }),
    { key: 'ArrowLeft' }
  )
  expect(screen.getByRole('group', { name: 'Ship now?' })).toBeTruthy()
  expect(
    within(screen.getByRole('group', { name: 'Ship now?' }))
      .getByRole('button', { name: /Yes/ })
      .getAttribute('aria-pressed')
  ).toBe('true')
  expect(run.getLatest().waitingLine?.line).toBe('Ship now?')
  expect(
    screen.getByRole('button', { name: /Deploy today: after checks\. Change answer/ })
  ).toBeTruthy()
  expect(run.posted).toEqual([])

  // Back from reopened Q1 un-skips Q0 and keeps Q1 folded and Q2's held draft preserved.
  fireEvent.click(screen.getByRole('button', { name: 'Back' }))
  expect(screen.getByRole('group', { name: 'Region?' })).toBeTruthy()
  expect(run.getLatest().waitingLine?.line).toBe('Region?')
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
  expect(screen.getByRole('button', { name: /Ship now: Yes\. Change answer/ })).toBeTruthy()
  expect(
    screen.getByRole('button', { name: /Deploy today: after checks\. Change answer/ })
  ).toBeTruthy()

  // Clicking a folded row directly reopens that question.
  fireEvent.click(screen.getByRole('button', { name: /Ship now: Yes\. Change answer/ }))
  expect(screen.getByRole('group', { name: 'Ship now?' })).toBeTruthy()
  expect(
    within(screen.getByRole('group', { name: 'Ship now?' }))
      .getByRole('button', { name: /Yes/ })
      .getAttribute('aria-pressed')
  ).toBe('true')
})

it('keeps selection and persisted reply target aligned across remount while preserving nonempty draft bindings', () => {
  const prompts = ['Region?', 'Ship now?', 'Deploy today?']
  const firstRun = mountCard('cr-5074112076', prompts)

  // Skip Q0 and Q1, unskip Q0, then unskip Q1 with an empty comment box.
  fireEvent.click(screen.getByRole('button', { name: 'Skip this question' }))
  fireEvent.click(screen.getByRole('button', { name: 'Skip this question' }))
  fireEvent.click(screen.getByRole('button', { name: /Region: Skipped\. Change answer/ }))
  fireEvent.click(screen.getByRole('button', { name: /Ship now: Skipped\. Change answer/ }))
  expect(screen.getByRole('group', { name: 'Ship now?' })).toBeTruthy()
  expect(firstRun.getLatest().waitingLine?.line).toBe('Ship now?')
  expect(firstRun.getLatest().steps?.selected).toBe(1)

  // Closing and reopening the item pane must restore Q1 as both displayed card and box target.
  firstRun.view.unmount()
  const reopenedRun = mountCard('cr-5074112076', prompts)
  expect(screen.getByRole('group', { name: 'Ship now?' })).toBeTruthy()
  expect(reopenedRun.getLatest().waitingLine?.line).toBe('Ship now?')
  expect(reopenedRun.getLatest().steps?.selected).toBe(1)

  // Submitting a comment-box answer lands on Q1 and clears selection back to Q0 across remounts.
  act(() => {
    reopenedRun.getLatest().fromBox('Custom Q1 answer', [], reopenedRun.getLatest().waitingLine!.id)
  })
  expect(
    screen.getByRole('button', { name: /Ship now: Custom Q1 answer\. Change answer/ })
  ).toBeTruthy()
  expect(screen.getByRole('group', { name: 'Region?' })).toBeTruthy()
  expect(reopenedRun.getLatest().waitingLine?.line).toBe('Region?')
  expect(reopenedRun.getLatest().steps?.selected).toBeNull()

  reopenedRun.view.unmount()
  const afterAnswerRun = mountCard('cr-5074112076', prompts)
  expect(screen.getByRole('group', { name: 'Region?' })).toBeTruthy()
  expect(afterAnswerRun.getLatest().waitingLine?.line).toBe('Region?')
  afterAnswerRun.view.unmount()

  // A nonempty draft started on Q1 keeps its persisted binding even after unskipping Q0 and remounting.
  const draftRun = mountCard('cr-5074112076-draft', prompts)
  fireEvent.click(screen.getByRole('button', { name: 'Skip this question' }))
  expect(screen.getByRole('group', { name: 'Ship now?' })).toBeTruthy()
  const draftScope = botItemCommentDraftScope(fixtureCos, 'item-cr-5074112076-draft')
  act(() => {
    writeNativeChatDraftCache(draftScope, 'draft for Q1')
  })
  expect(draftRun.getLatest().waitingLine?.line).toBe('Ship now?')
  fireEvent.click(screen.getByRole('button', { name: /Region: Skipped\. Change answer/ }))
  expect(screen.getByRole('group', { name: 'Region?' })).toBeTruthy()
  expect(draftRun.getLatest().waitingLine?.line).toBe('Ship now?')

  draftRun.view.unmount()
  const reopenedDraftRun = mountCard('cr-5074112076-draft', prompts)
  expect(screen.getByRole('group', { name: 'Region?' })).toBeTruthy()
  expect(reopenedDraftRun.getLatest().waitingLine?.line).toBe('Ship now?')
})
