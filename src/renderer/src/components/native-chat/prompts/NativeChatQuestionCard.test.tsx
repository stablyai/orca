// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import {
  getAllByLabelText,
  getByLabelText,
  getByRole,
  queryByLabelText,
  queryByRole
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeChatQuestionCard, type NativeChatQuestionCardProps } from './NativeChatQuestionCard'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  NATIVE_CHAT_DOCK_FIT_ATTRIBUTE,
  runNativeChatDockFit
} from '../pane/dock/native-chat-dock-fit'

import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'

// The real memory keeps a form only for a tab open in the app store; this keeps it for the test, so
// a card mounted again with the same memoryKey reads back what the last one kept.
const keptForms = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../pane/ownership/native-chat-view-memory', async () => ({
  ...(await vi.importActual('../pane/ownership/native-chat-view-memory')),
  useNativeChatViewMemory: (key: string | undefined) => ({
    saved: key === undefined ? undefined : keptForms.get(key),
    write: (value: unknown) => {
      if (key !== undefined) {
        keptForms.set(key, value)
      }
    }
  })
}))

// Answers must use option indices; labels can be duplicated and a non-first choice must retain its position.

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  keptForms.clear()
  vi.useRealTimers()
})

function renderCard(
  props: Partial<NativeChatQuestionCardProps> & Pick<NativeChatQuestionCardProps, 'prompt'>
): void {
  container.setAttribute('data-native-chat-root', 'true')
  act(() => {
    root.render(
      <TooltipProvider>
        <NativeChatQuestionCard onAnswer={() => {}} onCancel={() => {}} shouldFocus {...props} />
      </TooltipProvider>
    )
  })
}

const card = (): HTMLElement => container.querySelector<HTMLElement>('[role="group"]')!
const optionRows = (): HTMLButtonElement[] => [
  ...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')
]

function pressKey(init: KeyboardEventInit, target: EventTarget = document.body): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

const tabsOrSpaces: AskPrompt = {
  questions: [
    {
      question: 'Do you prefer tabs or spaces?',
      header: 'Indent',
      multiSelect: false,
      options: [{ label: 'Tabs' }, { label: 'Spaces' }]
    }
  ]
}

describe('NativeChatQuestionCard', () => {
  it('shows the question once in the band and omits its header, count, and arrows for one step', () => {
    renderCard({ prompt: tabsOrSpaces })

    expect(
      container.querySelectorAll('[data-testid="native-chat-question-card-title"]')
    ).toHaveLength(1)
    expect(
      container.querySelector('[data-testid="native-chat-question-card-title"]')?.textContent
    ).toBe('Do you prefer tabs or spaces?')
    expect(container.textContent).not.toContain('Indent')
    expect(container.textContent?.match(/Do you prefer tabs or spaces\?/g)).toHaveLength(1)
    expect(container.textContent).not.toContain('1 of 1')
    expect(container.querySelectorAll('[data-native-chat-question-step]')).toHaveLength(0)
  })

  it('shows the count and step arrows only for multi-step questions', () => {
    renderCard({
      prompt: { questions: [{ ...question('One'), header: 'Hidden header' }, question('Two')] }
    })

    expect(container.textContent).toContain('1 of 2')
    expect(container.querySelectorAll('[data-native-chat-question-step]')).toHaveLength(2)
    expect(card().getAttribute('aria-label')).toBe('One?, 1 of 2')
  })

  it('shows a multi-step question once even when its header repeats it', () => {
    const repeatedQuestion = 'Which slice should I open first?'
    renderCard({
      prompt: {
        questions: [
          {
            question: repeatedQuestion,
            header: repeatedQuestion,
            multiSelect: false,
            options: [{ label: 'One' }]
          },
          question('Two')
        ]
      }
    })

    expect(container.textContent?.match(/Which slice should I open first\?/g)).toHaveLength(1)
    expect(card().getAttribute('aria-label')).toBe('Which slice should I open first?, 1 of 2')
  })

  it('arrows past a title checkbox into the multiline answer and leaves only at its text edges', () => {
    container.setAttribute('data-native-chat-root', 'true')
    act(() => {
      root.render(
        <TooltipProvider>
          <NativeChatQuestionCard
            prompt={{
              questions: [{ ...tabsOrSpaces.questions[0]!, question: '- [ ] Tabs or spaces?' }]
            }}
            onAnswer={() => {}}
            onCancel={() => {}}
            freeTextInputs={[{ multiline: true }]}
            shouldFocus
          />
        </TooltipProvider>
      )
    })
    const field = container.querySelector('textarea')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(field, 'first\nlast')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const rows = container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')
    field.setSelectionRange(0, 0)
    act(() => rows[1]!.focus())
    pressKey({ key: 'ArrowDown' }, rows[1]!)
    expect(document.activeElement).toBe(field)
    expect([field.selectionStart, field.selectionEnd]).toEqual([10, 10])
    const pressAt = (start: number, end: number, key: string): boolean => {
      act(() => field.focus())
      field.setSelectionRange(start, end)
      return pressKey({ key }, field).defaultPrevented
    }

    expect(pressAt(3, 3, 'ArrowUp')).toBe(false)
    expect(pressAt(0, 0, 'ArrowDown')).toBe(false)
    expect(pressAt(0, 10, 'ArrowDown')).toBe(false)
    expect(document.activeElement).toBe(field)
    expect(pressAt(0, 0, 'ArrowUp')).toBe(true)
    expect(document.activeElement).toBe(rows[1])
    expect(pressAt(10, 10, 'ArrowDown')).toBe(true)
    expect(document.activeElement).toBe(rows[0])
  })

  it('shows a picked preview, keeps it on a second click, and confirms the digit-named option with Enter', () => {
    vi.useFakeTimers()
    container.setAttribute('data-native-chat-root', 'true')
    const onAnswer = vi.fn()
    act(() => {
      root.render(
        <NativeChatQuestionCard
          prompt={{
            questions: [
              {
                question: 'Which layout?',
                multiSelect: false,
                options: [
                  { label: 'Sidebar', preview: '| nav | main |' },
                  { label: 'Top bar', preview: '| nav |\n| main |' }
                ]
              }
            ]
          }}
          onAnswer={onAnswer}
          onCancel={() => {}}
          shouldFocus
        />
      )
    })
    const rows = container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')
    act(() => rows[0]!.focus())
    pressKey({ key: '2' }, rows[0]!)
    act(() => rows[1]!.click())
    act(() => vi.runAllTimers())
    expect(container.querySelector('button[aria-pressed="true"] + div')?.textContent).toBe(
      '| nav |\n| main |'
    )
    expect(document.activeElement).toBe(rows[1])
    expect(onAnswer).not.toHaveBeenCalled()
    pressKey({ key: 'ArrowUp' }, rows[1]!)
    pressKey({ key: '2' }, rows[0]!)
    expect(document.activeElement).toBe(rows[1])
    pressKey({ key: 'Enter' }, rows[1]!)
    expect(onAnswer).toHaveBeenCalledWith([{ indices: [1], other: '' }])
  })
  it('picks without sending when a note is added, then sends the pick and the note together', () => {
    vi.useFakeTimers()
    const onAnswer = vi.fn()
    renderCard({ prompt: tabsOrSpaces, onAnswer })
    act(() => getAllByLabelText(container, 'Add a note')[1]!.click())
    act(() => vi.runAllTimers())
    // The pick waits for Submit, and the cursor moves to the answer box.
    expect(onAnswer).not.toHaveBeenCalled()
    expect(optionRows()[1]!.getAttribute('aria-pressed')).toBe('true')
    const field = container.querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]')!
    expect(document.activeElement).toBe(field)
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(field, 'but wider')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // Clicking another row swaps the pick and keeps the note.
    act(() => optionRows()[0]!.click())
    act(() => vi.runAllTimers())
    expect(onAnswer).not.toHaveBeenCalled()
    expect(optionRows()[0]!.getAttribute('aria-pressed')).toBe('true')
    expect(optionRows()[1]!.getAttribute('aria-pressed')).toBe('false')
    pressKey({ key: 'Enter' }, field)
    expect(onAnswer).toHaveBeenCalledWith([{ indices: [0], other: 'but wider' }])
  })

  describe('where a single pick takes no note', () => {
    const answerField = (): HTMLTextAreaElement =>
      container.querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]')!
    const type = (value: string): void => {
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
        setter.call(answerField(), value)
        answerField().dispatchEvent(new Event('input', { bubbles: true }))
      })
    }

    it('offers no note beside a choice', () => {
      renderCard({ prompt: tabsOrSpaces, singlePickTakesNote: false })
      expect(optionRows()).toHaveLength(2)
      expect(queryByLabelText(container, 'Add a note')).toBeNull()
    })

    it('sends only the typed words when they follow a pick', () => {
      vi.useFakeTimers()
      const onAnswer = vi.fn()
      renderCard({ prompt: tabsOrSpaces, onAnswer, singlePickTakesNote: false })
      act(() => optionRows()[1]!.click())
      type('but wider')
      expect(optionRows()[1]!.getAttribute('aria-pressed')).toBe('false')
      act(() => vi.runAllTimers())
      expect(onAnswer).not.toHaveBeenCalled()
      pressKey({ key: 'Enter' }, answerField())
      expect(onAnswer).toHaveBeenCalledWith([{ indices: [], other: 'but wider' }])
    })

    it('sends only the pick, and advances, when it follows typed words', () => {
      vi.useFakeTimers()
      const onAnswer = vi.fn()
      renderCard({ prompt: tabsOrSpaces, onAnswer, singlePickTakesNote: false })
      type('but wider')
      act(() => optionRows()[1]!.click())
      act(() => vi.runAllTimers())
      expect(onAnswer).toHaveBeenCalledTimes(1)
      expect(onAnswer).toHaveBeenCalledWith([{ indices: [1], other: '' }])
      // The words leave the answer, not the field.
      expect(answerField().value).toBe('but wider')
    })

    it('still sends picks and typed words together on a multi-select question', () => {
      const onAnswer = vi.fn()
      renderCard({
        prompt: { questions: [{ ...tabsOrSpaces.questions[0]!, multiSelect: true }] },
        onAnswer,
        singlePickTakesNote: false
      })
      act(() => optionRows()[0]!.click())
      type('both')
      pressKey({ key: 'Enter' }, answerField())
      expect(onAnswer).toHaveBeenCalledWith([{ indices: [0], other: 'both' }])
    })
  })

  describe('where a pick and its note were kept while picks took notes', () => {
    const answerField = (): HTMLTextAreaElement =>
      container.querySelector<HTMLTextAreaElement>('[data-native-chat-answer-field]')!
    const noteButtons = (): HTMLElement[] => [
      ...container.querySelectorAll<HTMLElement>('[aria-label="Add a note"]')
    ]
    const pressed = (): (string | null)[] =>
      optionRows().map((row) => row.getAttribute('aria-pressed'))
    const type = (value: string): void => {
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
        setter.call(answerField(), value)
        answerField().dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    // A pick and a typed note on the second row, as a host that takes notes keeps them.
    const keepPickAndNote = (props: Partial<NativeChatQuestionCardProps>): void => {
      renderCard({ prompt: tabsOrSpaces, ...props, singlePickTakesNote: true })
      act(() => noteButtons()[1]!.click())
      type('NOTE')
    }

    it('shows and sends only the note once picks take no note', () => {
      const onAnswer = vi.fn()
      keepPickAndNote({ onAnswer })
      // A host reconnected without notes, or one not yet confirmed.
      renderCard({ prompt: tabsOrSpaces, onAnswer, singlePickTakesNote: false })
      expect(noteButtons()).toHaveLength(0)
      // No row shows as picked, and the typed note stays in the field as the answer.
      expect(pressed()).toEqual(['false', 'false'])
      expect(answerField().value).toBe('NOTE')
      expect(getByRole(container, 'button', { name: 'Submit' })).toBeTruthy()
      pressKey({ key: 'Enter' }, answerField())
      expect(onAnswer).toHaveBeenCalledWith([{ indices: [], other: 'NOTE' }])
    })

    it('picks the row its digit names, alone, as a row picked beside no note', () => {
      vi.useFakeTimers()
      const onAnswer = vi.fn()
      keepPickAndNote({ onAnswer })
      renderCard({ prompt: tabsOrSpaces, onAnswer, singlePickTakesNote: false })
      pressKey({ key: '2' }, card())
      expect(pressed()).toEqual(['false', 'true'])
      act(() => vi.runAllTimers())
      expect(onAnswer).toHaveBeenCalledWith([{ indices: [1], other: '' }])
      // The typed words leave the answer, not the field.
      expect(answerField().value).toBe('NOTE')
    })

    it('returns the pick beside its note once picks take notes again', () => {
      const onAnswer = vi.fn()
      keepPickAndNote({ onAnswer })
      renderCard({ prompt: tabsOrSpaces, onAnswer, singlePickTakesNote: false })
      expect(pressed()).toEqual(['false', 'false'])
      // With the note emptied the kept pick answers, and with words typed again the note does.
      type('')
      expect(pressed()).toEqual(['false', 'true'])
      type('NOTE')
      expect(pressed()).toEqual(['false', 'false'])
      renderCard({ prompt: tabsOrSpaces, onAnswer, singlePickTakesNote: true })
      expect(noteButtons()).toHaveLength(2)
      expect(pressed()).toEqual(['false', 'true'])
      pressKey({ key: 'Enter' }, answerField())
      expect(onAnswer).toHaveBeenCalledWith([{ indices: [1], other: 'NOTE' }])
    })

    it('reads a step the same way after stepping away and back, and sends what it shows', () => {
      vi.useFakeTimers()
      const onAnswer = vi.fn()
      const prompt = { questions: [question('One'), question('Two')] }
      keepPickAndNote({ prompt, onAnswer })
      renderCard({ prompt, onAnswer, singlePickTakesNote: false })
      act(() => getByRole(container, 'button', { name: 'Next' }).click())
      act(() => getByRole(container, 'button', { name: 'Back' }).click())
      expect(pressed()).toEqual(['false', 'false'])
      expect(answerField().value).toBe('NOTE')
      act(() => getByRole(container, 'button', { name: 'Next' }).click())
      act(() => optionRows()[0]!.click())
      act(() => vi.runAllTimers())
      expect(onAnswer).toHaveBeenCalledWith([
        { indices: [], other: 'NOTE' },
        { indices: [0], other: '' }
      ])
    })

    it('reads a remembered pick and note the same way when the card mounts again', () => {
      const onAnswer = vi.fn()
      keepPickAndNote({ onAnswer, memoryKey: 'indent' })
      act(() => root.unmount())
      root = createRoot(container)
      // A reopened tab's remote host is unconfirmed at first, then takes notes.
      renderCard({
        prompt: tabsOrSpaces,
        onAnswer,
        memoryKey: 'indent',
        singlePickTakesNote: false
      })
      expect(pressed()).toEqual(['false', 'false'])
      expect(answerField().value).toBe('NOTE')
      renderCard({ prompt: tabsOrSpaces, onAnswer, memoryKey: 'indent', singlePickTakesNote: true })
      expect(pressed()).toEqual(['false', 'true'])
      pressKey({ key: 'Enter' }, answerField())
      expect(onAnswer).toHaveBeenCalledWith([{ indices: [1], other: 'NOTE' }])
    })
  })

  it('keeps the cursor in place when a note is added while the answer is being cancelled', () => {
    renderCard({ prompt: tabsOrSpaces, isCancelling: true })
    act(() => getAllByLabelText(container, 'Add a note')[1]!.click())
    expect(optionRows()[1]!.getAttribute('aria-pressed')).toBe('false')
    expect(document.activeElement).not.toBe(
      container.querySelector('[data-native-chat-answer-field]')
    )
  })

  it('submits with a second Enter on the last step instead of deselecting the pick', () => {
    vi.useFakeTimers()
    container.setAttribute('data-native-chat-root', 'true')
    const onAnswer = vi.fn()
    act(() => {
      root.render(
        <TooltipProvider>
          <NativeChatQuestionCard
            prompt={tabsOrSpaces}
            onAnswer={onAnswer}
            onCancel={() => {}}
            shouldFocus
          />
        </TooltipProvider>
      )
    })
    const rows = container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')
    act(() => rows[1]!.focus())
    pressKey({ key: 'Enter' }, rows[1]!)
    expect(rows[1]!.getAttribute('aria-pressed')).toBe('true')
    // Before the auto-advance fires, Enter on the chosen row submits it.
    pressKey({ key: 'Enter' }, rows[1]!)
    expect(onAnswer).toHaveBeenCalledWith([{ indices: [1], other: '' }])
    act(() => vi.runAllTimers())
    expect(onAnswer).toHaveBeenCalledTimes(1)
  })

  it('offers Skip and submit on the last step once an earlier question is answered', () => {
    vi.useFakeTimers()
    const onAnswer = vi.fn()
    const onCancel = vi.fn()
    renderCard({
      prompt: { questions: [question('One'), question('Two'), question('Three')] },
      onAnswer,
      onCancel
    })
    const skip = (): void => act(() => getByRole(container, 'button', { name: 'Skip' }).click())
    skip()
    skip()
    expect(optionRows()[0]!.textContent).toContain('Three A')
    // With nothing answered, the last step still offers Skip, which dismisses.
    expect(getByRole(container, 'button', { name: 'Skip' })).toBeTruthy()

    act(() => getByRole(container, 'button', { name: 'Previous question' }).click())
    act(() => getByRole(container, 'button', { name: 'Previous question' }).click())
    act(() => optionRows()[1]!.click())
    act(() => vi.runAllTimers())
    skip()
    expect(optionRows()[0]!.textContent).toContain('Three A')
    expect(queryByRole(container, 'button', { name: 'Skip' })).toBeNull()
    act(() => getByRole(container, 'button', { name: 'Skip and submit' }).click())
    expect(onCancel).not.toHaveBeenCalled()
    expect(onAnswer).toHaveBeenCalledWith([
      { indices: [1], other: '' },
      { indices: [], other: '' },
      { indices: [], other: '' }
    ])
  })

  it('sends Submit to the open step instead of skipping it when the caller needs every answer', () => {
    vi.useFakeTimers()
    const onAnswer = vi.fn()
    renderCard({
      prompt: { questions: [question('One'), question('Two'), question('Three')] },
      onAnswer,
      requiresEveryAnswer: true
    })
    act(() => optionRows()[1]!.click())
    act(() => vi.runAllTimers())
    act(() => getByRole(container, 'button', { name: 'Skip' }).click())
    expect(container.textContent).toContain('3 of 3')
    expect(queryByRole(container, 'button', { name: 'Skip and submit' })).toBeNull()
    act(() => getByRole(container, 'button', { name: 'Submit' }).click())
    expect(onAnswer).not.toHaveBeenCalled()
    expect(container.textContent).toContain('2 of 3')
    expect(document.activeElement).toBe(card())
  })

  it('opens on the card itself so no option looks picked, and steps and confirms from there', () => {
    vi.useFakeTimers()
    const onAnswer = vi.fn()
    renderCard({ prompt: { questions: [question('One'), question('Two')] }, onAnswer })
    expect(document.activeElement).toBe(card())
    expect(card().getAttribute('aria-label')).toBe('One?, 1 of 2')
    expect(optionRows().map((row) => row.getAttribute('aria-pressed'))).toEqual(['false', 'false'])
    // Enter on the card with nothing answered neither picks option 1 nor moves on.
    pressKey({ key: 'Enter' }, card())
    expect(optionRows().map((row) => row.getAttribute('aria-pressed'))).toEqual(['false', 'false'])
    expect(container.textContent).toContain('1 of 2')
    pressKey({ key: 'ArrowRight' }, card())
    expect(container.textContent).toContain('2 of 2')
    expect(document.activeElement).toBe(card())
    pressKey({ key: 'ArrowLeft' }, card())
    expect(container.textContent).toContain('1 of 2')
    pressKey({ key: '2' }, card())
    act(() => vi.runAllTimers())
    expect(container.textContent).toContain('2 of 2')
    pressKey({ key: '1' }, card())
    act(() => card().focus())
    pressKey({ key: 'Enter' }, card())
    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect(onAnswer).toHaveBeenCalledWith([
      { indices: [1], other: '' },
      { indices: [0], other: '' }
    ])
  })

  it('steps with the header arrows, marks an answered step and moves back from step 2', () => {
    vi.useFakeTimers()
    renderCard({ prompt: { questions: [question('One'), question('Two'), question('Three')] } })
    // The count and the two arrows are the only step controls; no per-step bar.
    expect(container.querySelectorAll('[data-native-chat-question-step]')).toHaveLength(2)
    expect(getByRole(container, 'button', { name: 'Previous question' })).toHaveProperty(
      'disabled',
      true
    )
    expect(queryByRole(container, 'button', { name: 'Back' })).toBeNull()
    act(() => optionRows()[0]!.click())
    act(() => vi.runAllTimers())
    expect(container.textContent).toContain('2 of 3')
    expect(queryByLabelText(container, 'Answered')).toBeNull()
    act(() => getByRole(container, 'button', { name: 'Previous question' }).click())
    expect(container.textContent).toContain('1 of 3')
    expect(getByLabelText(container, 'Answered')).toBeTruthy()
    act(() => getByRole(container, 'button', { name: 'Next question' }).click())
    act(() => getByRole(container, 'button', { name: 'Next question' }).click())
    expect(container.textContent).toContain('3 of 3')
    expect(getByRole(container, 'button', { name: 'Next question' })).toHaveProperty(
      'disabled',
      true
    )
    act(() => getByRole(container, 'button', { name: 'Back' }).click())
    expect(container.textContent).toContain('2 of 3')
  })

  it('shows a trailing (Recommended) as a pill while the option keeps its full name', () => {
    renderCard({
      prompt: {
        questions: [
          {
            question: 'Indent?',
            multiSelect: false,
            options: [{ label: 'Spaces (Recommended)' }, { label: 'Tabs' }]
          }
        ]
      }
    })
    const recommended = getByRole(container, 'button', { name: /Spaces \(Recommended\)/ })
    expect(recommended.querySelector('[aria-hidden="true"]')?.textContent).toBe('Spaces')
    expect(recommended.textContent).toContain('Recommended')
    expect(optionRows()[1]!.textContent).toBe('2Tabs')
  })

  it('sends once per press before the caller answers, retries after a refusal, and holds while pending', () => {
    // The caller refuses every answer (no pending state), so each later press must try again.
    const onAnswer = vi.fn()
    renderCard({ prompt: tabsOrSpaces, onAnswer })
    act(() => optionRows()[0]!.focus())
    pressKey({ key: 'Enter' }, optionRows()[0]!)
    // Two presses before the next commit: the second must not send again.
    act(() => {
      for (let i = 0; i < 2; i++) {
        optionRows()[0]!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
        )
      }
    })
    expect(onAnswer).toHaveBeenCalledTimes(1)
    pressKey({ key: 'Enter' }, optionRows()[0]!)
    expect(onAnswer).toHaveBeenCalledTimes(2)
    renderCard({ prompt: tabsOrSpaces, onAnswer, isSubmitting: true })
    pressKey({ key: 'Enter' }, card())
    renderCard({ prompt: tabsOrSpaces, onAnswer, isCancelling: true })
    act(() => card().focus())
    pressKey({ key: 'Enter' }, card())
    expect(onAnswer).toHaveBeenCalledTimes(2)
  })

  it('answers one typed step per Enter press, never with a held key', () => {
    const onAnswer = vi.fn()
    const typed = (header: string): AskPrompt['questions'][number] => ({
      question: `${header}?`,
      header,
      multiSelect: false,
      options: []
    })
    renderCard({ prompt: { questions: [typed('One'), typed('Two'), typed('Three')] }, onAnswer })
    const field = (): HTMLTextAreaElement => container.querySelector('textarea')!
    const type = (value: string): void =>
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
        setter.call(field(), value)
        field().dispatchEvent(new Event('input', { bubbles: true }))
      })
    type('first')
    pressKey({ key: 'Enter' }, field())
    expect(container.textContent).toContain('2 of 3')
    // The key is still down: auto-repeat must not answer step 2 for the person.
    pressKey({ key: 'Enter', repeat: true }, field())
    pressKey({ key: 'Enter', repeat: true }, field())
    expect(container.textContent).toContain('2 of 3')
    type('second')
    pressKey({ key: 'Enter' }, field())
    type('third')
    pressKey({ key: 'Enter', repeat: true }, field())
    expect(onAnswer).not.toHaveBeenCalled()
    pressKey({ key: 'Enter' }, field())
    expect(onAnswer).toHaveBeenCalledTimes(1)
  })
})

function question(header: string): AskPrompt['questions'][number] {
  return {
    question: `${header}?`,
    header,
    multiSelect: false,
    options: [{ label: `${header} A` }, { label: `${header} B` }]
  }
}

describe('NativeChatQuestionCard in a short dock', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.head.querySelector('#dock-fit-overflow')?.remove()
  })

  // At level "card" the card is squeezed to 120px with its Submit row at 130-186px; only at
  // "transcript" does the dock reach the whole 186px card.
  function fitLevelFor(prompt: AskPrompt): string | null {
    const style = document.createElement('style')
    style.id = 'dock-fit-overflow'
    style.textContent = '.overflow-hidden{overflow-y:hidden}.overflow-y-auto{overflow-y:auto}'
    document.head.append(style)
    container.setAttribute('data-native-chat-root', 'true')
    act(() => {
      root.render(
        <TooltipProvider>
          <div data-native-chat-dock>
            <NativeChatQuestionCard prompt={prompt} onAnswer={() => {}} onCancel={() => {}} />
          </div>
        </TooltipProvider>
      )
    })
    const level = (): string => container.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE) ?? ''
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockImplementation(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fitting reads only `length`, which a one-rect array has.
      () => [new DOMRect()] as unknown as DOMRectList
    )
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return this.hasAttribute('data-native-chat-dock-clip') ? 120 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const roomy = level().includes('transcript')
      const cardBottom = roomy || !level().includes('card') ? 186 : 120
      if (this.hasAttribute('data-native-chat-dock')) {
        return new DOMRect(0, 0, 100, roomy ? 400 : 120)
      }
      if (
        this.hasAttribute('data-native-chat-question-card') ||
        this.hasAttribute('data-native-chat-dock-clip')
      ) {
        return new DOMRect(0, 0, 100, cardBottom)
      }
      if (this.classList.contains('native-chat-question-card-footer')) {
        return new DOMRect(0, 130, 100, 56)
      }
      return new DOMRect(0, 0, 100, 40)
    })
    const dock = container.querySelector<HTMLElement>('[data-native-chat-dock]')!
    runNativeChatDockFit(container, dock)
    return container.getAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE)
  }

  it('gives up the transcript floor before hiding a typed-only answer', () => {
    expect(
      fitLevelFor({
        questions: [{ question: 'Which build is on the phone?', multiSelect: false, options: [] }]
      })
    ).toBe('queue composer card history transcript')
  })

  it('still lets a card with options scroll first', () => {
    expect(fitLevelFor(tabsOrSpaces)).toBe('queue composer card')
  })
})
