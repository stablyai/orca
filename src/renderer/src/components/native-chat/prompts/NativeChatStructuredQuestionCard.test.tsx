// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { getByRole, queryAllByLabelText } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalQuestion } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHostCapabilityState } from '../../../../../shared/agent-session/capabilities/structured-agent-session-host-capability'
import {
  AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUESTION_ANSWER_NOTES_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatStructuredQuestionCard } from './NativeChatStructuredQuestionCard'

const host = vi.hoisted(() => ({
  notes: 'unknown' as StructuredAgentSessionHostCapabilityState,
  attachments: 'unknown' as StructuredAgentSessionHostCapabilityState
}))

// As the real hook, a card with no host to ask reads `unknown`.
vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability', () => ({
  useStructuredAgentSessionHostCapabilityState: (target: unknown, capability: string) =>
    target === null
      ? 'unknown'
      : capability === AGENT_SESSION_QUESTION_ANSWER_NOTES_RUNTIME_CAPABILITY
        ? host.notes
        : capability === AGENT_SESSION_QUESTION_ANSWER_ATTACHMENTS_RUNTIME_CAPABILITY
          ? host.attachments
          : 'unknown'
}))

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  host.notes = 'unknown'
  host.attachments = 'unknown'
  vi.useFakeTimers()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

/** A question the host lets go unanswered, or (`skippable: false`) one it requires. */
const question = (n: number, skippable = true): AgentJournalQuestion => ({
  id: `q${n}`,
  question: `Question ${n}?`,
  header: `Step ${n}`,
  multiSelect: false,
  options: [
    { id: `q${n}:a`, label: `${n} A` },
    { id: `q${n}:b`, label: `${n} B` }
  ],
  ...(skippable ? { skippable: true as const } : {})
})

function renderCard(
  questions: AgentJournalQuestion[],
  props: Partial<Parameters<typeof NativeChatStructuredQuestionCard>[0]> = {}
) {
  const onAnswer = vi.fn()
  const onCancel = vi.fn()
  act(() => {
    root.render(
      <TooltipProvider>
        <NativeChatStructuredQuestionCard
          questions={questions}
          onAnswer={onAnswer}
          onCancel={onCancel}
          {...props}
        />
      </TooltipProvider>
    )
  })
  return { onAnswer, onCancel }
}

const button = (name: string): HTMLButtonElement => {
  const found = getByRole(container, 'button', { name })
  if (!(found instanceof HTMLButtonElement)) {
    throw new Error(`${name} is not a button`)
  }
  return found
}
const title = (): string | null =>
  container.querySelector('[data-testid="native-chat-question-card-title"]')!.textContent
/** Moves one question with the header's arrows. */
const step = (direction: 'Previous question' | 'Next question'): void => {
  act(() => button(direction).click())
}
/** Picks an option on the current step and lets the single-select auto-advance run. */
const pick = (optionIndex: number): void => {
  act(() =>
    container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')[optionIndex]!.click()
  )
  act(() => vi.runAllTimers())
}

it('sends a partly answered set when the user skips the later questions and presses Submit', () => {
  const { onAnswer, onCancel } = renderCard([question(1), question(2), question(3)])

  pick(1)
  act(() => button('Skip').click())
  act(() => button('Skip and submit').click())

  expect(onCancel).not.toHaveBeenCalled()
  expect(onAnswer).toHaveBeenCalledTimes(1)
  expect(onAnswer).toHaveBeenCalledWith({
    kind: 'answers',
    answers: [
      { questionId: 'q1', optionIds: ['q1:b'] },
      { questionId: 'q2', optionIds: [] },
      { questionId: 'q3', optionIds: [] }
    ]
  })
})

it('offers no Skip on a required question and takes Submit back to it instead of sending', () => {
  // Also how every question from a host that predates skippable questions behaves.
  const { onAnswer } = renderCard([
    question(1),
    { ...question(2, false), freeTextQuestionId: 'q2' },
    question(3)
  ])

  pick(1)
  expect(title()).toBe('Question 2?')
  expect(button('Next').disabled).toBe(true)
  // Enter on the unanswered required step keeps it too.
  act(() => {
    container
      .querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(title()).toBe('Question 2?')

  // Stepping past it by the header arrow: the last step says Next and returns to it rather than sending.
  step('Next question')
  act(() => button('Next').click())
  expect(onAnswer).not.toHaveBeenCalled()
  expect(title()).toBe('Question 2?')

  pick(0)
  act(() => button('Skip and submit').click())
  expect(onAnswer).toHaveBeenCalledWith({
    kind: 'answers',
    answers: [
      { questionId: 'q1', optionIds: ['q1:b'] },
      { questionId: 'q2', optionIds: ['q2:a'] },
      { questionId: 'q3', optionIds: [] }
    ]
  })
})

it('keeps Submit idle on an unanswered required last question until it is answered', () => {
  const { onAnswer } = renderCard([question(1), question(2, false)])

  pick(1)
  expect(title()).toBe('Question 2?')
  expect(button('Submit').disabled).toBe(true)

  pick(0)
  expect(onAnswer).toHaveBeenCalledWith({
    kind: 'answers',
    answers: [
      { questionId: 'q1', optionIds: ['q1:b'] },
      { questionId: 'q2', optionIds: ['q2:a'] }
    ]
  })
})

it('counts a picked choice with an empty label as an answer to a required question', () => {
  // An ACP form enum may offer '' as a choice; answered-ness follows the pick, not its label.
  const emptyChoice = (n: number): AgentJournalQuestion => ({
    ...question(n, false),
    options: [
      { id: `q${n}:empty`, label: '' },
      { id: `q${n}:b`, label: `${n} B` }
    ]
  })
  const { onAnswer } = renderCard([question(1), emptyChoice(2), emptyChoice(3)])

  pick(1)
  pick(0)
  // The non-final required step, revisited: its empty-label pick lets Next through.
  step('Previous question')
  expect(button('Next').disabled).toBe(false)
  // The final required step submits on its empty-label pick.
  step('Next question')
  pick(0)
  expect(onAnswer).toHaveBeenCalledWith({
    kind: 'answers',
    answers: [
      { questionId: 'q1', optionIds: ['q1:b'] },
      { questionId: 'q2', optionIds: ['q2:empty'] },
      { questionId: 'q3', optionIds: ['q3:empty'] }
    ]
  })
})

it('offers a note beside a choice only when the host takes a pick and a note together', () => {
  const typed = { ...question(1), freeTextQuestionId: 'q1' }
  const notes = (): number => queryAllByLabelText(container, 'Add a note').length
  const local = { kind: 'local' } as const

  // Named by target alone, without attachTo, as a bot group's card names its host.
  host.notes = 'supported'
  renderCard([typed], { target: local })
  expect(notes()).toBe(2)

  host.notes = 'unsupported'
  renderCard([typed], { target: local })
  expect(notes()).toBe(0)

  // A host not yet heard from, or whose probe failed, is taken as one without notes.
  host.notes = 'unknown'
  renderCard([typed], { target: local })
  expect(notes()).toBe(0)

  // A chat's card names its host through attachTo.
  host.notes = 'supported'
  const attachTo = {
    target: local,
    paneKey: 'p',
    tabId: 't',
    sessionId: 's',
    runtimeEnvironmentId: null
  }
  renderCard([typed], { attachTo })
  expect(notes()).toBe(2)

  // With no host named, there is none to take a note.
  renderCard([typed])
  expect(notes()).toBe(0)
})

it('offers a note beside a choice by the same rule on a card that also takes files', () => {
  const typed = { ...question(1), freeTextQuestionId: 'q1' }
  const notes = (): number => queryAllByLabelText(container, 'Add a note').length
  const attachTo = {
    target: { kind: 'local' } as const,
    paneKey: 'p',
    tabId: 't',
    sessionId: 's',
    runtimeEnvironmentId: null
  }
  host.attachments = 'supported'

  host.notes = 'supported'
  renderCard([typed], { attachTo })
  // The card takes files, so its notes follow the host's notes probe through that card too.
  expect(queryAllByLabelText(container, 'Attach files')).toHaveLength(1)
  expect(notes()).toBe(2)

  host.notes = 'unsupported'
  renderCard([typed], { attachTo })
  expect(queryAllByLabelText(container, 'Attach files')).toHaveLength(1)
  expect(notes()).toBe(0)

  host.notes = 'unknown'
  renderCard([typed], { attachTo })
  expect(notes()).toBe(0)
})
