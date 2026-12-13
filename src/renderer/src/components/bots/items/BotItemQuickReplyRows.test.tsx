// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import {
  getDefaultSettings,
  getDefaultVoiceSettings
} from '../../../../../shared/orca-profiles/constants'
import { captureInsertionTarget, insertText } from '../../dictation/dictation-insertion-target'
import { DICTATION_CONTROL_EVENT } from '../../dictation/dictation-control-events'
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

afterEach(() => {
  cleanup()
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
