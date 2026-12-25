// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { getByRole, queryByRole } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeChatQuestionCard, type NativeChatQuestionCardProps } from './NativeChatQuestionCard'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useNativeChatComposerMount } from '../composer/focus/native-chat-composer-mount'
import type { NativeChatComposerInput } from '../composer/editor/native-chat-composer-input'
import { noteComposerKey } from './native-chat-prompt-card-draft-handoff'
import {
  NATIVE_CHAT_DOCK_FIT_ATTRIBUTE,
  runNativeChatDockFit
} from '../pane/dock/native-chat-dock-fit'

import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'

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

const draftInput: NativeChatComposerInput = {
  value: 'now rename step',
  selectionStart: 0,
  selectionEnd: 0,
  disabled: false,
  focus: () => {},
  select: () => {},
  setSelectionRange: () => {},
  contains: (node) => node instanceof HTMLTextAreaElement
}
const notComposing = (): boolean => false

function ComposerWithDraft(): React.JSX.Element {
  useNativeChatComposerMount('scope', draftInput, notComposing, false)
  return <textarea autoFocus onKeyDownCapture={noteComposerKey} />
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

  it('shows the count and disabled Back only for multi-step questions, with no header arrows', () => {
    renderCard({
      prompt: { questions: [{ ...question('One'), header: 'Hidden header' }, question('Two')] }
    })

    expect(container.querySelector('[data-native-chat-question-count]')?.textContent).toContain(
      '1 / 2'
    )
    expect(container.textContent).toContain('1 of 2')
    expect(container.querySelectorAll('[data-native-chat-question-step]')).toHaveLength(0)
    expect(getByRole(container, 'button', { name: 'Back' })).toHaveProperty('disabled', true)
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
        <NativeChatQuestionCard
          prompt={{
            questions: [{ ...tabsOrSpaces.questions[0]!, question: '- [ ] Tabs or spaces?' }]
          }}
          onAnswer={() => {}}
          onCancel={() => {}}
          freeTextInputs={[{ multiline: true }]}
          shouldFocus
        />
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
  it('submits with a second Enter on the last step instead of deselecting the pick', () => {
    vi.useFakeTimers()
    container.setAttribute('data-native-chat-root', 'true')
    const onAnswer = vi.fn()
    act(() => {
      root.render(
        <NativeChatQuestionCard
          prompt={tabsOrSpaces}
          onAnswer={onAnswer}
          onCancel={() => {}}
          shouldFocus
        />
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

    act(() => getByRole(container, 'button', { name: 'Back' }).click())
    act(() => getByRole(container, 'button', { name: 'Back' }).click())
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

  // The wrong option would go to the agent, with no way to take it back.
  it('does not answer with a digit of the draft it interrupted, only with one meant for the card', () => {
    vi.useFakeTimers()
    const onAnswer = vi.fn()
    const type = (text: string): void => {
      for (const key of text) {
        pressKey({ key }, document.activeElement!)
        act(() => vi.advanceTimersByTime(300))
      }
    }
    const openOverDraft = (prompt = tabsOrSpaces): void => {
      container.setAttribute('data-native-chat-root', 'true')
      act(() => root.render(<ComposerWithDraft />))
      type('p')
      renderCard({ prompt, onAnswer })
      expect(document.activeElement).toBe(card())
    }
    openOverDraft()
    type('2 to setup')
    act(() => vi.advanceTimersByTime(2000))
    type('2 and 1')
    expect(onAnswer).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(3000))
    type('2')
    expect(onAnswer.mock.calls).toEqual([[[{ indices: [1], other: '' }]]])

    openOverDraft()
    pressKey({ key: 'ArrowDown' }, card())
    type('2')
    expect(onAnswer).toHaveBeenCalledTimes(2)

    openOverDraft()
    act(() => card().dispatchEvent(new Event('pointerdown', { bubbles: true })))
    type('a2')
    expect(onAnswer).toHaveBeenCalledTimes(3)

    openOverDraft({ questions: [question('One'), ...tabsOrSpaces.questions] })
    pressKey({ key: 'ArrowRight' }, card())
    type('2')
    expect(onAnswer).toHaveBeenCalledTimes(4)
  })

  it('answers at once over a draft nobody is typing, also after a card whose wait was ended', () => {
    vi.useFakeTimers()
    const onAnswer = vi.fn()
    container.setAttribute('data-native-chat-root', 'true')
    act(() => root.render(<ComposerWithDraft />))
    pressKey({ key: 'p' }, document.activeElement!)
    act(() => vi.advanceTimersByTime(3000))
    renderCard({ prompt: tabsOrSpaces, onAnswer })
    pressKey({ key: '2' }, card())
    act(() => vi.advanceTimersByTime(300))
    expect(onAnswer).toHaveBeenCalledTimes(1)

    act(() => root.render(<ComposerWithDraft />))
    pressKey({ key: 'p' }, document.activeElement!)
    renderCard({ prompt: tabsOrSpaces, onAnswer })
    act(() => card().dispatchEvent(new Event('pointerdown', { bubbles: true })))
    act(() => root.render(<ComposerWithDraft />))
    renderCard({ prompt: tabsOrSpaces, onAnswer })
    pressKey({ key: '2' }, card())
    act(() => vi.advanceTimersByTime(300))
    expect(onAnswer).toHaveBeenCalledTimes(2)
  })

  it('answers with a digit right after a letter when no draft was interrupted', () => {
    vi.useFakeTimers()
    const onAnswer = vi.fn()
    renderCard({ prompt: tabsOrSpaces, onAnswer })
    pressKey({ key: 'a' }, card())
    pressKey({ key: '2' }, card())
    act(() => vi.runAllTimers())
    expect(onAnswer.mock.calls).toEqual([[[{ indices: [1], other: '' }]]])
  })

  it('keeps Back disabled on step 1, moves with Back/Next/arrows, and preserves focus when Back disables', () => {
    vi.useFakeTimers()
    renderCard({
      prompt: { questions: [question('One'), question('Two'), question('Three')] },
      shouldFocus: false
    })
    expect(container.querySelectorAll('[data-native-chat-question-step]')).toHaveLength(0)
    expect(getByRole(container, 'button', { name: 'Back' })).toHaveProperty('disabled', true)
    act(() => optionRows()[0]!.click())
    act(() => vi.runAllTimers())
    expect(container.textContent).toContain('2 / 3')
    expect(container.textContent).toContain('2 of 3')
    const back = getByRole(container, 'button', { name: 'Back' })
    expect(back).toHaveProperty('disabled', false)
    act(() => back.focus())
    act(() => back.click())
    expect(container.textContent).toContain('1 / 3')
    expect(getByRole(container, 'button', { name: 'Back' })).toHaveProperty('disabled', true)
    // Back became disabled on step 1: focus stays on the card rather than dropping to body.
    expect(document.activeElement).toBe(card())
    act(() => getByRole(container, 'button', { name: 'Next' }).click())
    act(() => getByRole(container, 'button', { name: 'Skip' }).click())
    expect(container.textContent).toContain('3 / 3')
    act(() => getByRole(container, 'button', { name: 'Back' }).click())
    expect(container.textContent).toContain('2 / 3')
  })

  it('shows radio or checkbox indicators and right-side number hints for options 1 through 9 only', () => {
    renderCard({
      prompt: {
        questions: [
          {
            question: 'Pick one',
            multiSelect: false,
            options: Array.from({ length: 10 }, (_, i) => ({ label: `Choice ${i + 1}` }))
          },
          {
            question: 'Pick several',
            multiSelect: true,
            options: [{ label: 'Alpha' }, { label: 'Beta' }]
          }
        ]
      }
    })
    expect(
      container.querySelectorAll('[data-native-chat-question-indicator="radio"]')
    ).toHaveLength(10)
    expect(container.querySelectorAll('[data-native-chat-question-key]')).toHaveLength(9)
    expect(optionRows()[9]!.querySelector('[data-native-chat-question-key]')).toBeNull()
    act(() => getByRole(container, 'button', { name: 'Skip' }).click())
    expect(
      container.querySelectorAll('[data-native-chat-question-indicator="checkbox"]')
    ).toHaveLength(2)
  })

  it('keeps Skip/Submit on a normal bottom row when typed answers are disabled for a single question', () => {
    renderCard({ prompt: tabsOrSpaces, allowOther: false })
    expect(container.querySelector('[data-native-chat-answer-field]')).toBeNull()
    expect(queryByRole(container, 'button', { name: 'Back' })).toBeNull()
    expect(container.querySelector('[data-native-chat-question-count]')).toBeNull()
    const footer = container.querySelector<HTMLElement>('.native-chat-question-card-footer')!
    expect(getByRole(footer, 'button', { name: 'Skip' })).toBeTruthy()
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
    expect(
      recommended.querySelector('[data-native-chat-question-recommended]')?.previousElementSibling
        ?.textContent
    ).toBe('Spaces')
    expect(recommended.textContent).toContain('Recommended')
    expect(optionRows()[1]!.textContent).toBe('Tabs2')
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

describe('NativeChatQuestionCard jump target', () => {
  it('jumps to the target step and cancels a pending auto-advance so it does not skip it', () => {
    vi.useFakeTimers()
    const onJumped = vi.fn()
    const prompt: AskPrompt = {
      questions: [question('One'), question('Two'), question('Three'), question('Four')]
    }
    renderCard({ prompt })
    act(() => optionRows()[0]!.click())
    // A single-select pick schedules the 200ms advance; the jump must cancel it.
    renderCard({ prompt, jumpToStep: 2, onJumped })
    expect(container.textContent).toContain('3 of 4')
    expect(onJumped).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(300))
    expect(container.textContent).toContain('3 of 4')
    // Jumping again after returning to the earlier step keeps the draft and jumps again.
    act(() => getByRole(container, 'button', { name: 'Back' }).click())
    act(() => getByRole(container, 'button', { name: 'Back' }).click())
    expect(container.textContent).toContain('1 of 4')
    expect(optionRows()[0]!.getAttribute('aria-pressed')).toBe('true')
    renderCard({ prompt, jumpToStep: null })
    renderCard({ prompt, jumpToStep: 2, onJumped })
    expect(container.textContent).toContain('3 of 4')
    expect(onJumped).toHaveBeenCalledTimes(2)
    act(() => getByRole(container, 'button', { name: 'Back' }).click())
    act(() => getByRole(container, 'button', { name: 'Back' }).click())
    expect(optionRows()[0]!.getAttribute('aria-pressed')).toBe('true')
  })

  it('cancels an auto-advance even when the target step is the current one', () => {
    vi.useFakeTimers()
    const onJumped = vi.fn()
    const prompt: AskPrompt = {
      questions: [question('One'), question('Two'), question('Three'), question('Four')]
    }
    renderCard({ prompt })
    pressKey({ key: 'ArrowRight' }, card())
    pressKey({ key: 'ArrowRight' }, card())
    expect(container.textContent).toContain('3 of 4')
    act(() => optionRows()[0]!.click())
    renderCard({ prompt, jumpToStep: 2, onJumped })
    expect(onJumped).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(300))
    expect(container.textContent).toContain('3 of 4')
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

  // At level "card" the card is 120px tall: its scroll region is 0..64 (content 130px) and its
  // pinned footer sits inside the card at 64..120. Without options, the scroll region stays
  // overflow-hidden until "transcript", so it gives up the transcript floor before hiding the answer.
  function fitLevelFor(prompt: AskPrompt, opts: { footerClipped?: boolean } = {}): string | null {
    const style = document.createElement('style')
    style.id = 'dock-fit-overflow'
    style.textContent =
      '.overflow-y-auto{overflow-y:auto}[data-native-chat-root]:not([data-native-chat-dock-fit~="transcript"]) [data-native-chat-dock] .native-chat-question-card-scroll[data-native-chat-typed-only]{overflow-y:hidden}'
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
      if (!this.hasAttribute('data-native-chat-dock-clip')) {
        return 0
      }
      return level().includes('transcript') ? 130 : 64
    })
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
      this: HTMLElement
    ) {
      return this.hasAttribute('data-native-chat-dock-clip') ? 130 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const roomy = level().includes('transcript')
      const cardBottom = roomy ? 186 : 120
      if (this.hasAttribute('data-native-chat-dock')) {
        return new DOMRect(0, 0, 100, roomy ? 400 : 120)
      }
      if (this.hasAttribute('data-native-chat-question-card')) {
        return new DOMRect(0, 0, 100, cardBottom)
      }
      if (this.hasAttribute('data-native-chat-dock-clip')) {
        return new DOMRect(0, 0, 100, roomy ? 130 : 64)
      }
      if (this.classList.contains('native-chat-question-card-footer')) {
        return opts.footerClipped && !roomy
          ? new DOMRect(0, 130, 100, 56)
          : new DOMRect(0, cardBottom - 56, 100, 56)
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

  it('lets a card with options scroll inside its upper region while keeping its footer pinned', () => {
    expect(fitLevelFor(tabsOrSpaces)).toBe('queue composer card')
    // A clipped pinned footer never passes at level "card".
    expect(fitLevelFor(tabsOrSpaces, { footerClipped: true })).toBe(
      'queue composer card history transcript'
    )
    const scrollRegion = container.querySelector('.native-chat-question-card-scroll')!
    const footer = container.querySelector('.native-chat-question-card-footer')!
    expect(scrollRegion.hasAttribute('data-native-chat-dock-clip')).toBe(true)
    expect(scrollRegion.contains(footer)).toBe(false)
  })

  it('resets the unified scroll region to the top on step change and preserves paste and Enter contracts', () => {
    const onAnswer = vi.fn()
    renderCard({
      prompt: { questions: [question('One'), question('Two')] },
      onAnswer
    })
    const scrollRegion = container.querySelector<HTMLElement>('.native-chat-question-card-scroll')!
    const field = container.querySelector<HTMLTextAreaElement>('textarea')!
    // Single-line paste flattens line breaks to spaces; Enter advances to step 2.
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(field, 'first line\nsecond line')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(field.value).toBe('first line second line')
    scrollRegion.scrollTop = 90
    pressKey({ key: 'Enter' }, field)
    expect(container.textContent).toContain('2 of 2')
    expect(scrollRegion.scrollTop).toBe(0)
  })

  it('keeps long typed-only answers scrollable outside the main dock such as in a subagent sheet', () => {
    const style = document.createElement('style')
    style.id = 'dock-fit-overflow'
    style.textContent =
      '.overflow-y-auto{overflow-y:auto}[data-native-chat-root]:not([data-native-chat-dock-fit~="transcript"]) [data-native-chat-dock] .native-chat-question-card-scroll[data-native-chat-typed-only]{overflow-y:hidden}'
    document.head.append(style)
    container.setAttribute('data-native-chat-root', 'true')
    // Active main dock without the transcript token; sheet prompt sits outside data-native-chat-dock.
    container.setAttribute(NATIVE_CHAT_DOCK_FIT_ATTRIBUTE, 'queue composer card')
    const longAnswer = Array.from({ length: 16 }, (_, i) => `Line ${i + 1} detail`).join('\n')
    act(() => {
      root.render(
        <TooltipProvider>
          <div data-native-chat-subagent-sheet="">
            <NativeChatQuestionCard
              prompt={{
                questions: [{ question: 'Short question?', multiSelect: false, options: [] }]
              }}
              freeTextInputs={[{ multiline: true, initialValue: longAnswer }]}
              onAnswer={() => {}}
              onCancel={() => {}}
            />
          </div>
        </TooltipProvider>
      )
    })
    const scrollRegion = container.querySelector<HTMLElement>('.native-chat-question-card-scroll')!
    const field = container.querySelector<HTMLTextAreaElement>('textarea')!
    expect(field.value.split('\n')).toHaveLength(16)
    expect(getComputedStyle(scrollRegion).overflowY).toBe('auto')
  })

  it('pins the inline answer row and Skip/Submit outside the scroll region for a single question', () => {
    renderCard({ prompt: tabsOrSpaces })
    const scrollRegion = container.querySelector('.native-chat-question-card-scroll')!
    const footer = container.querySelector('.native-chat-question-card-footer')!
    const answerField = container.querySelector('[data-native-chat-answer-field]')!
    const skip = getByRole(container, 'button', { name: 'Skip' })
    expect(queryByRole(container, 'button', { name: 'Back' })).toBeNull()
    expect(container.querySelector('[data-native-chat-question-count]')).toBeNull()
    expect(scrollRegion.contains(answerField)).toBe(false)
    expect(footer.contains(answerField)).toBe(true)
    expect(footer.contains(skip)).toBe(true)
  })
})
