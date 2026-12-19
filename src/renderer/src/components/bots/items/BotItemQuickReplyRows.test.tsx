// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState, type RefObject } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import {
  getDefaultSettings,
  getDefaultVoiceSettings
} from '../../../../../shared/orca-profiles/constants'
import { captureInsertionTarget, insertText } from '../../dictation/dictation-insertion-target'
import { DICTATION_CONTROL_EVENT } from '../../dictation/dictation-control-events'
import {
  createDictationKeptRecording,
  type DictationKeptRecording
} from '../../dictation/dictation-kept-recording'
import type { DictationSession } from '../../dictation/dictation-session-machine'
import { createDictationTranscriptDelivery } from '../../dictation/dictation-transcript-delivery'
import { useDictationQueuedSend } from '../../dictation/use-dictation-queued-send'
import { BotItemQuickReplyRows } from './BotItemQuickReplyRows'

const initialSettings = useAppStore.getState().settings
const initialDictationState = useAppStore.getState().dictationState

function enableVoiceDictation(): void {
  const base = initialSettings ?? getDefaultSettings('/tmp/mock-home')
  useAppStore.setState({
    settings: {
      ...base,
      voice: { ...getDefaultVoiceSettings(), enabled: true, dictationMode: 'toggle' }
    },
    dictationState: 'idle'
  })
}

const ORIGINAL_UA = navigator.userAgent

function setUserAgent(ua: string): void {
  Object.defineProperty(window.navigator, 'userAgent', {
    value: ua,
    configurable: true
  })
}

beforeEach(() => {
  setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
})

afterEach(() => {
  cleanup()
  setUserAgent(ORIGINAL_UA)
  useAppStore.setState({ settings: initialSettings, dictationState: initialDictationState })
})

function Controlled({ onOther }: { onOther: (words: string) => void }): React.JSX.Element {
  const [other, setOther] = useState('a long answer')
  return (
    <BotItemQuickReplyRows
      question="Merge it now?"
      quickReplies={[{ label: 'Merge it', recommended: false }]}
      onPick={() => {}}
      onOther={onOther}
      onAnswerInBox={() => {}}
      other={other}
      onOtherChange={setOther}
    />
  )
}

it('leaves a controlled Other… field to its owner, so a refused answer keeps its words', () => {
  const onOther = vi.fn()
  render(<Controlled onOther={onOther} />)
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(onOther).toHaveBeenCalledWith('a long answer')
  expect(field.value).toBe('a long answer')
})

it('clears its own Other… field once the answer goes', () => {
  const onOther = vi.fn()
  render(
    <BotItemQuickReplyRows
      question="Merge it now?"
      quickReplies={[{ label: 'Merge it', recommended: false }]}
      onPick={() => {}}
      onOther={onOther}
      onAnswerInBox={() => {}}
    />
  )
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')
  fireEvent.change(field, { target: { value: 'my words' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(onOther).toHaveBeenCalledWith('my words')
  expect(field.value).toBe('')
})

it('renders a voice dictation button when enabled and inserts dictated text into Other…', async () => {
  enableVoiceDictation()
  const actions: unknown[] = []
  const onControl = (event: Event): void => {
    if (event instanceof CustomEvent) {
      actions.push(event.detail)
    }
  }
  document.addEventListener(DICTATION_CONTROL_EVENT, onControl)
  try {
    render(
      <TooltipProvider>
        <Controlled onOther={() => {}} />
      </TooltipProvider>
    )
    const field = screen.getByRole<HTMLTextAreaElement>('textbox')
    const mic = screen.getByRole('button', { name: 'Start dictation' })
    fireEvent.click(mic)
    expect(document.activeElement).toBe(field)
    expect(actions).toEqual(['toggle'])

    const target = captureInsertionTarget()
    expect(target?.kind).toBe('composer')
    // Even if focus moves to the Stop button before transcription finishes, insertion still lands cleanly.
    mic.focus()
    let landed = false
    await act(async () => {
      landed = await insertText('with visual\nproof', target!)
    })
    expect(landed).toBe(true)
    expect(field.value).toBe('a long answer with visual proof')
  } finally {
    document.removeEventListener(DICTATION_CONTROL_EVENT, onControl)
  }
})

it('refuses late dictation into Other… after unmount', async () => {
  enableVoiceDictation()
  const { unmount } = render(
    <TooltipProvider>
      <Controlled onOther={() => {}} />
    </TooltipProvider>
  )
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')
  field.focus()
  const target = captureInsertionTarget()
  expect(target?.kind).toBe('composer')
  unmount()
  expect(await insertText('late words', target!)).toBe(false)
})

it.each([
  { heard: 'neither of them', cleared: false, checked: false, answered: ['neither of them'] },
  { heard: 'neither of them', cleared: true, checked: false, answered: [] },
  { heard: 'neither of them', cleared: true, checked: true, answered: [] },
  { heard: '', cleared: false, checked: false, answered: [] }
])(
  'never answers with an option in place of dictated words (heard "$heard", cleared $cleared, checked $checked)',
  async ({ heard, cleared, checked, answered }) => {
    const answers: string[] = []
    const sessionRef: RefObject<DictationSession> = {
      current: { phase: 'listening', run: 1, sessionId: 'session', heardFinalText: false }
    }
    const keptRef: RefObject<DictationKeptRecording | null> = { current: null }
    let release = async (_run: number, _confirmed: boolean): Promise<void> => {}
    function Harness(): React.JSX.Element {
      release = useDictationQueuedSend(sessionRef, keptRef).release
      return (
        <BotItemQuickReplyRows
          question="Merge it now?"
          quickReplies={[{ label: 'Merge it', recommended: true }]}
          multi={checked}
          onPick={(reply) => void answers.push(reply.label)}
          onOther={(words) => void answers.push(words)}
          onAnswerInBox={() => {}}
        />
      )
    }
    render(<Harness />)
    if (checked) {
      fireEvent.click(screen.getByRole('button', { name: /Merge it/ }))
    }
    const field = screen.getByRole<HTMLTextAreaElement>('textbox')
    field.focus()
    const target = captureInsertionTarget()
    const deliver = createDictationTranscriptDelivery()
    keptRef.current = createDictationKeptRecording(target, deliver, {})

    fireEvent.keyDown(field, { key: 'Enter' })
    if (heard) {
      deliver(heard, target)
      await act(() => deliver.settled())
    }
    if (cleared) {
      fireEvent.change(field, { target: { value: '' } })
    }
    await act(() => release(1, heard !== ''))
    expect(answers).toEqual(answered)

    sessionRef.current = { phase: 'idle', run: 2, sessionId: null, heardFinalText: false }
    fireEvent.change(field, { target: { value: '' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(answers).toEqual(checked ? ['Merge it'] : answered)
  }
)

it('keeps mid-string caret across consecutive blurred dictation inserts', async () => {
  enableVoiceDictation()
  render(
    <TooltipProvider>
      <Controlled onOther={() => {}} />
    </TooltipProvider>
  )
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')
  const mic = screen.getByRole('button', { name: 'Start dictation' })
  field.focus()
  field.setSelectionRange(1, 1)
  fireEvent.select(field)

  const target = captureInsertionTarget()
  expect(target?.kind).toBe('composer')
  // Clicking Stop/Finish blurs the textarea; consecutive finals should stay at the logical caret.
  mic.focus()
  await act(async () => {
    expect(await insertText('very', target!)).toBe(true)
  })
  expect(field.value).toBe('a very long answer')
  await act(async () => {
    expect(await insertText('good', target!)).toBe(true)
  })
  expect(field.value).toBe('a very good long answer')
})

it('steps focus across options and Other… with Cmd+Up/Down on macOS and places entry caret at end', () => {
  render(
    <div data-bot-item-pane="">
      <BotItemQuickReplyRows
        question="Merge PR?"
        quickReplies={[
          { label: 'Yes, merge', recommended: true },
          { label: 'No, hold', recommended: false }
        ]}
        other="Wait"
        onOtherChange={() => {}}
        onPick={() => {}}
        onOther={() => {}}
        onAnswerInBox={() => {}}
      />
    </div>
  )
  const pane = document.querySelector<HTMLElement>('[data-bot-item-pane]')!
  const opt1 = screen.getByRole('button', { name: /Yes, merge/ })
  const opt2 = screen.getByRole('button', { name: /No, hold/ })
  const other = screen.getByRole<HTMLTextAreaElement>('textbox')

  expect(screen.queryByRole('status')).toBeNull()

  fireEvent.keyDown(pane, { key: 'ArrowDown', metaKey: true })
  expect(document.activeElement).toBe(opt1)
  // Programmatic Cmd/Ctrl+Up/Down focus does not trigger :focus-visible in Chromium, so options must use :focus styling.
  expect(opt1.className).toContain('focus:ring-2')
  expect(opt1.className).toContain('focus:ring-ring/50')
  expect(opt1.className).not.toContain('focus-visible:ring-2')

  fireEvent.keyDown(opt1, { key: 'ArrowDown', metaKey: true })
  expect(document.activeElement).toBe(opt2)
  expect(opt2.className).toContain('focus:ring-2')
  expect(opt2.className).toContain('focus:bg-foreground/5')

  fireEvent.keyDown(opt2, { key: 'ArrowDown', metaKey: true })
  expect(document.activeElement).toBe(other)
  expect(other.selectionStart).toBe(4)
  expect(other.selectionEnd).toBe(4)

  // Wrap around from Other… (at end boundary) back to first option.
  fireEvent.keyDown(other, { key: 'ArrowDown', metaKey: true })
  expect(document.activeElement).toBe(opt1)
})

it('preserves native macOS Cmd+Up/Down inside non-empty Other… until caret is at boundary, while Win/Linux Ctrl+Up steps out immediately', () => {
  const { unmount } = render(
    <div data-bot-item-pane="">
      <BotItemQuickReplyRows
        question="Merge PR?"
        quickReplies={[{ label: 'Yes', recommended: true }]}
        other="Hold on"
        onOtherChange={() => {}}
        onPick={() => {}}
        onOther={() => {}}
        onAnswerInBox={() => {}}
      />
    </div>
  )
  const opt1 = screen.getByRole('button', { name: /Yes/ })
  const other = screen.getByRole<HTMLTextAreaElement>('textbox')
  other.focus()
  other.setSelectionRange(4, 4)

  const firstMac = new KeyboardEvent('keydown', {
    key: 'ArrowUp',
    metaKey: true,
    bubbles: true,
    cancelable: true
  })
  other.dispatchEvent(firstMac)
  expect(firstMac.defaultPrevented).toBe(false)
  expect(document.activeElement).toBe(other)

  other.setSelectionRange(0, 0)
  fireEvent.keyDown(other, { key: 'ArrowUp', metaKey: true })
  expect(document.activeElement).toBe(opt1)

  unmount()
  setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
  render(
    <div data-bot-item-pane="">
      <BotItemQuickReplyRows
        question="Merge PR?"
        quickReplies={[{ label: 'Yes', recommended: true }]}
        other="Hold on"
        onOtherChange={() => {}}
        onPick={() => {}}
        onOther={() => {}}
        onAnswerInBox={() => {}}
      />
    </div>
  )
  const winOpt1 = screen.getByRole('button', { name: /Yes/ })
  const winOther = screen.getByRole<HTMLTextAreaElement>('textbox')
  winOther.focus()
  winOther.setSelectionRange(4, 4)
  fireEvent.keyDown(winOther, { key: 'ArrowUp', ctrlKey: true })
  expect(document.activeElement).toBe(winOpt1)
})

it('ignores Mod+Alt, Mod+Shift, and other editable inputs', () => {
  render(
    <div data-bot-item-pane="">
      <textarea aria-label="Comment box" />
      <BotItemQuickReplyRows
        question="Merge PR?"
        quickReplies={[{ label: 'Yes', recommended: true }]}
        onPick={() => {}}
        onOther={() => {}}
        onAnswerInBox={() => {}}
      />
    </div>
  )
  const commentBox = screen.getByLabelText('Comment box')
  commentBox.focus()

  fireEvent.keyDown(commentBox, { key: 'ArrowDown', metaKey: true })
  expect(document.activeElement).toBe(commentBox)

  const pane = document.querySelector<HTMLElement>('[data-bot-item-pane]')!
  const altEv = new KeyboardEvent('keydown', {
    key: 'ArrowDown',
    metaKey: true,
    altKey: true,
    bubbles: true,
    cancelable: true
  })
  pane.dispatchEvent(altEv)
  expect(altEv.defaultPrevented).toBe(false)

  const shiftEv = new KeyboardEvent('keydown', {
    key: 'ArrowDown',
    metaKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true
  })
  pane.dispatchEvent(shiftEv)
  expect(shiftEv.defaultPrevented).toBe(false)
})
