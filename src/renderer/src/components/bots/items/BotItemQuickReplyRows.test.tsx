// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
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
  publishBots([])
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

const ownerBot = makeTestBot({ id: 'owner-1', name: 'Atlas', folder: 'atlas' })
const designerBot = makeTestBot({ id: 'designer-1', name: 'Designer', folder: 'designer' })
const DESIGNER_TOKEN = '[Bot: Designer](bot:designer-1)'

function MentionRows({ onOther }: { onOther: (words: string) => void }): React.JSX.Element {
  return (
    <BotItemQuickReplyRows
      question="Who reviews the follow-up?"
      quickReplies={[{ label: 'Me', recommended: true }]}
      bot={ownerBot}
      onPick={() => {}}
      onOther={onOther}
      onAnswerInBox={() => {}}
    />
  )
}

function typeOther(field: HTMLTextAreaElement, words: string): void {
  fireEvent.change(field, { target: { value: words } })
  field.setSelectionRange(words.length, words.length)
  fireEvent.select(field)
}

it('opens the bot list on @ in Other…, inserts the structured token on Enter, and sends it as the answer', () => {
  publishBots([ownerBot, designerBot])
  const onOther = vi.fn()
  render(<MentionRows onOther={onOther} />)
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')

  typeOther(field, '@des')
  const option = screen
    .getAllByRole('option')
    .find((entry) => entry.textContent?.includes('Designer'))
  expect(option).toBeTruthy()

  // The pick's Enter writes the token; it does not submit the answer.
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(onOther).not.toHaveBeenCalled()
  expect(field.value.trim()).toBe(DESIGNER_TOKEN)

  fireEvent.keyDown(field, { key: 'Enter' })
  expect(onOther).toHaveBeenCalledWith(DESIGNER_TOKEN)
})

it('lets ArrowDown move the @ highlight in Other… before Enter picks', () => {
  publishBots([ownerBot, designerBot])
  const onOther = vi.fn()
  render(<MentionRows onOther={onOther} />)
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')

  typeOther(field, '@')
  const options = screen.getAllByRole('option')
  expect(options.length).toBeGreaterThan(1)
  const highlighted = (): HTMLElement =>
    screen.getAllByRole('option').find((entry) => entry.getAttribute('aria-selected') === 'true')!
  const before = highlighted()
  fireEvent.keyDown(field, { key: 'ArrowDown' })
  const after = highlighted()
  expect(after.textContent).not.toBe(before.textContent)
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(onOther).not.toHaveBeenCalled()
  expect(field.value.trim()).toBe(
    after.textContent?.includes('Designer') ? DESIGNER_TOKEN : '[Bot: Atlas](bot:owner-1)'
  )
})

it('dismisses the @ list with Escape in Other… without submitting', () => {
  publishBots([ownerBot, designerBot])
  const onOther = vi.fn()
  render(<MentionRows onOther={onOther} />)
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')

  typeOther(field, '@des')
  expect(
    screen.getAllByRole('option').some((entry) => entry.textContent?.includes('Designer'))
  ).toBe(true)
  fireEvent.keyDown(field, { key: 'Escape' })
  expect(screen.queryAllByRole('option')).toEqual([])
  expect(onOther).not.toHaveBeenCalled()
  expect(field.value).toBe('@des')
})
