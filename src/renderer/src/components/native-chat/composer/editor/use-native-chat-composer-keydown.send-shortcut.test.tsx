// @vitest-environment happy-dom

import React, { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useImeEnterGestureOwnership } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStore } from '@/store'
import {
  deriveComposerAutocomplete,
  type ComposerAutocomplete
} from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { NativeChatFollowUpBehavior } from '../../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import {
  applyMarkdownTextEdit,
  type MarkdownTextEdit
} from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { NativeChatSendShortcut } from '../../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import { useNativeChatSteerChordPreview } from '../controls/use-native-chat-steer-chord-preview'
import { useNativeChatMentionChatDrill } from '../pickers/use-native-chat-mention-chat-drill'
import type { NativeChatMentionFiles } from '../pickers/use-native-chat-mention-files'
import type { NativeChatBotChatPicker } from '../../native-chat-mention-chats'
import type { NativeChatComposerSendIntent } from '../submit/native-chat-composer-send-intent'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { useNativeChatComposerKeyDown } from './use-native-chat-composer-keydown'

const LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64) Orca/1.0'
const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Orca/1.0'
const NO_AUTOCOMPLETE: ComposerAutocomplete = { mode: 'none' }
const NO_FILES: NativeChatMentionFiles = { files: [], loading: false, failed: false }
function noop(): void {}

function setUserAgent(userAgent: string): void {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent)
}

function setConfiguredSendShortcut(nativeChatSendShortcut: NativeChatSendShortcut): void {
  useAppStore.setState((state) => ({
    settings: {
      ...(state.settings ?? getDefaultSettings('~')),
      nativeChatSendShortcut
    }
  }))
}

function dispatchKey(
  element: HTMLElement,
  type: 'keydown' | 'keyup',
  init: KeyboardEventInit & { keyCode?: number }
): KeyboardEvent {
  const { keyCode, ...rest } = init
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...rest })
  if (keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: keyCode })
  }
  act(() => {
    element.dispatchEvent(event)
  })
  return event
}

function ComposerHarness({
  initialDraft = 'first line',
  autocomplete = NO_AUTOCOMPLETE,
  mentionFiles = NO_FILES,
  onSend,
  completeMention = noop,
  completePickerItem = noop,
  dispatchPickerCommand = noop,
  steerHead,
  chordSteersHead = false,
  alternateSend
}: {
  initialDraft?: string
  autocomplete?: ComposerAutocomplete
  mentionFiles?: NativeChatMentionFiles
  onSend?: (intent?: NativeChatComposerSendIntent, submittedDraft?: string) => void
  completeMention?: (path: string) => void
  completePickerItem?: (item: NativeChatPickerItem) => void
  dispatchPickerCommand?: (item: Extract<NativeChatPickerItem, { kind: 'command' }>) => void
  steerHead?: () => boolean
  chordSteersHead?: boolean
  alternateSend?: NativeChatFollowUpBehavior
}): React.JSX.Element {
  const [draft, setDraft] = useState(initialDraft)
  const [caret, setCaret] = useState(initialDraft.length)
  const root = useRef<HTMLDivElement>(null)
  const ime = useImeEnterGestureOwnership()
  const inputRef = useRef<NativeChatComposerInput | null>(null)
  inputRef.current = {
    value: draft,
    selectionStart: caret,
    selectionEnd: caret,
    disabled: false,
    focus: () => {},
    select: () => {},
    setSelectionRange: (start: number) => setCaret(start),
    applyTextEdit: (edit: MarkdownTextEdit) => {
      setDraft(applyMarkdownTextEdit(draft, edit))
      setCaret(edit.selection.end)
      return true
    }
  }
  const send = (intent?: NativeChatComposerSendIntent): void => {
    if (draft.trim() === '') {
      return
    }
    onSend?.(intent, draft)
    setDraft('')
    setCaret(0)
  }
  const steerChord = useNativeChatSteerChordPreview(
    root,
    { alternateSend, hasDraft: draft.trim() !== '', chordSteersHead },
    steerHead,
    send,
    autocomplete.mode !== 'none'
  )
  const onKeyDown = useNativeChatComposerKeyDown({
    inputRef,
    autocomplete,
    mentionFiles,
    completeMention,
    activeSuggestion: 0,
    draft,
    isComposing: ime.isComposing,
    completePickerItem,
    dispatchPickerCommand,
    dismissPicker: () => {},
    interrupt: undefined,
    send,
    steerHead,
    chordSteersHead,
    alternateSend,
    chordHold: steerChord.hold,
    setActiveSuggestion: () => {},
    setDraft,
    setCaret
  })
  return (
    <div ref={root}>
      <textarea
        data-native-chat-prompt-editor="true"
        aria-label="Message"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value)
          setCaret(event.target.value.length)
        }}
        onCompositionStart={() => ime.setComposing(true)}
        onCompositionEnd={() => ime.setComposing(false)}
        onKeyDownCapture={(event) => {
          if (!ime.ownsKeyDown(event)) {
            onKeyDown(event)
          }
        }}
      />
    </div>
  )
}

beforeEach(() => {
  vi.useFakeTimers()
  window.localStorage.clear()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  setUserAgent(LINUX_UA)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('useNativeChatComposerKeyDown send shortcut modes', () => {
  it('keeps Enter as normal send and Shift+Enter as newline by default', () => {
    const onSend = vi.fn()
    render(<ComposerHarness initialDraft="hello" onSend={onSend} />)
    const editor = screen.getByRole('textbox', { name: 'Message' })

    const shiftEnter = dispatchKey(editor, 'keydown', { key: 'Enter', shiftKey: true })
    expect(shiftEnter.defaultPrevented).toBe(false)
    expect(onSend).not.toHaveBeenCalled()

    const plainEnter = dispatchKey(editor, 'keydown', { key: 'Enter' })
    expect(plainEnter.defaultPrevented).toBe(true)
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledWith(undefined, 'hello')
  })

  it('keeps picker ownership of Mod+Enter in default enter mode instead of sending an unfinished mention', () => {
    const onSend = vi.fn()
    const completeMention = vi.fn()
    const { rerender } = render(
      <ComposerHarness
        initialDraft="check @src"
        autocomplete={{ mode: 'mention', query: 'src', triggerKey: '@:6' }}
        mentionFiles={{ files: ['src/index.ts'], loading: false, failed: false }}
        completeMention={completeMention}
        onSend={onSend}
      />
    )
    const editor = screen.getByRole('textbox', { name: 'Message' })

    expect(dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true }).defaultPrevented).toBe(
      true
    )
    expect(completeMention).toHaveBeenCalledTimes(1)
    expect(completeMention).toHaveBeenCalledWith('src/index.ts')
    expect(onSend).not.toHaveBeenCalled()

    rerender(
      <ComposerHarness
        initialDraft="check @src"
        autocomplete={{ mode: 'mention', query: 'src', triggerKey: '@:6' }}
        mentionFiles={{ files: [], loading: true, failed: false }}
        completeMention={completeMention}
        onSend={onSend}
      />
    )
    expect(dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true }).defaultPrevented).toBe(
      true
    )
    expect(onSend).not.toHaveBeenCalled()
  })

  it('uses Ctrl+Enter to send on Linux/Windows and leaves plain Enter for newlines and Markdown lists', () => {
    setConfiguredSendShortcut('mod-enter')
    const onSend = vi.fn()
    render(<ComposerHarness initialDraft="- item 1" onSend={onSend} />)
    const editor = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })

    // Plain Enter continues the Markdown list instead of sending.
    const listEnter = dispatchKey(editor, 'keydown', { key: 'Enter' })
    expect(listEnter.defaultPrevented).toBe(true)
    expect(editor.value).toBe('- item 1\n- ')
    expect(onSend).not.toHaveBeenCalled()

    // Plain Enter on normal prose is left unprevented so the editor inserts a newline.
    fireEvent.change(editor, { target: { value: 'line 1' } })
    const proseEnter = dispatchKey(editor, 'keydown', { key: 'Enter' })
    expect(proseEnter.defaultPrevented).toBe(false)
    expect(onSend).not.toHaveBeenCalled()

    // Meta+Enter on Linux does not send; Ctrl+Enter sends once and ignores auto-repeat.
    dispatchKey(editor, 'keydown', { key: 'Enter', metaKey: true })
    expect(onSend).not.toHaveBeenCalled()

    const repeatCtrlEnter = dispatchKey(editor, 'keydown', {
      key: 'Enter',
      ctrlKey: true,
      repeat: true
    })
    expect(repeatCtrlEnter.defaultPrevented).toBe(true)
    expect(onSend).not.toHaveBeenCalled()

    const ctrlEnter = dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true })
    expect(ctrlEnter.defaultPrevented).toBe(true)
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('uses Cmd+Enter on macOS and does not send on Ctrl+Enter or plain Enter', () => {
    setUserAgent(MAC_UA)
    setConfiguredSendShortcut('mod-enter')
    const onSend = vi.fn()
    render(<ComposerHarness initialDraft="mac prompt" onSend={onSend} />)
    const editor = screen.getByRole('textbox', { name: 'Message' })

    expect(dispatchKey(editor, 'keydown', { key: 'Enter' }).defaultPrevented).toBe(false)
    dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true })
    expect(onSend).not.toHaveBeenCalled()

    const cmdEnter = dispatchKey(editor, 'keydown', { key: 'Enter', metaKey: true })
    expect(cmdEnter.defaultPrevented).toBe(true)
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledWith(undefined, 'mac prompt')
  })

  it('confirms @ mention items on Enter/Tab in mod-enter mode and leaves Enter unblocked while files load', () => {
    setConfiguredSendShortcut('mod-enter')
    const onSend = vi.fn()
    const completeMention = vi.fn()
    const { rerender } = render(
      <ComposerHarness
        initialDraft="check @src"
        autocomplete={{ mode: 'mention', query: 'src', triggerKey: '@:6' }}
        mentionFiles={{ files: ['src/index.ts'], loading: false, failed: false }}
        completeMention={completeMention}
        onSend={onSend}
      />
    )
    const editor = screen.getByRole('textbox', { name: 'Message' })

    expect(dispatchKey(editor, 'keydown', { key: 'Enter' }).defaultPrevented).toBe(true)
    expect(completeMention).toHaveBeenCalledTimes(1)
    expect(completeMention).toHaveBeenCalledWith('src/index.ts')
    expect(onSend).not.toHaveBeenCalled()

    // While mention files are still loading with 0 matches, Tab stays captured but plain Enter can insert a newline.
    rerender(
      <ComposerHarness
        initialDraft="user@domain.com"
        autocomplete={{ mode: 'mention', query: 'domain.com', triggerKey: '@:4' }}
        mentionFiles={{ files: [], loading: true, failed: false }}
        completeMention={completeMention}
        onSend={onSend}
      />
    )
    expect(dispatchKey(editor, 'keydown', { key: 'Tab' }).defaultPrevented).toBe(true)
    expect(dispatchKey(editor, 'keydown', { key: 'Enter' }).defaultPrevented).toBe(false)
    expect(onSend).not.toHaveBeenCalled()
  })

  it('completes / command suggestions on plain Enter in mod-enter mode and sends on Ctrl+Enter', () => {
    setConfiguredSendShortcut('mod-enter')
    const onSend = vi.fn()
    const completePickerItem = vi.fn()
    const dispatchPickerCommand = vi.fn()
    const slashAutocomplete = deriveComposerAutocomplete('/cl', 3, [
      { name: 'clear', description: 'Clear conversation' }
    ])
    render(
      <ComposerHarness
        initialDraft="/cl"
        autocomplete={slashAutocomplete}
        completePickerItem={completePickerItem}
        dispatchPickerCommand={dispatchPickerCommand}
        onSend={onSend}
      />
    )
    const editor = screen.getByRole('textbox', { name: 'Message' })

    // Plain Enter confirms the selected command suggestion without dispatching/sending immediately.
    expect(dispatchKey(editor, 'keydown', { key: 'Enter' }).defaultPrevented).toBe(true)
    expect(completePickerItem).toHaveBeenCalledTimes(1)
    expect(completePickerItem).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'command', name: 'clear', token: '/clear' })
    )
    expect(dispatchPickerCommand).not.toHaveBeenCalled()
    expect(onSend).not.toHaveBeenCalled()

    // Ctrl+Enter submits directly even while the slash menu is open.
    expect(dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true }).defaultPrevented).toBe(
      true
    )
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledWith(undefined, '/cl')
  })

  it('blocks Enter, Ctrl+Enter, and Ctrl+Shift+Enter during IME composition until conversion settles', () => {
    setConfiguredSendShortcut('mod-enter')
    const onSend = vi.fn()
    const completeMention = vi.fn()
    const steerHead = vi.fn(() => true)
    render(
      <ComposerHarness
        initialDraft="日本語"
        autocomplete={{ mode: 'mention', query: 'a', triggerKey: '@:0' }}
        mentionFiles={{ files: ['a.ts'], loading: false, failed: false }}
        completeMention={completeMention}
        steerHead={steerHead}
        chordSteersHead
        alternateSend="steer"
        onSend={onSend}
      />
    )
    const editor = screen.getByRole('textbox', { name: 'Message' })

    act(() => {
      editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    })
    dispatchKey(editor, 'keydown', { key: 'Enter', isComposing: true })
    dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true, isComposing: true })
    dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true, shiftKey: true, keyCode: 229 })
    expect(onSend).not.toHaveBeenCalled()
    expect(completeMention).not.toHaveBeenCalled()
    expect(steerHead).not.toHaveBeenCalled()

    act(() => {
      editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    })
    // Even after compositionend, keyCode 229 remains IME-owned.
    dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true, keyCode: 229 })
    expect(onSend).not.toHaveBeenCalled()

    // Committed Ctrl+Enter sends once.
    dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true })
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledWith(undefined, '日本語')
  })

  it('remaps alternate follow-up send and empty-composer steerHead to Mod+Shift+Enter without conflict', () => {
    setConfiguredSendShortcut('mod-enter')
    const onSend = vi.fn()
    const steerHead = vi.fn(() => true)
    render(
      <ComposerHarness
        initialDraft="follow-up"
        onSend={onSend}
        steerHead={steerHead}
        chordSteersHead
        alternateSend="queue"
      />
    )
    const editor = screen.getByRole('textbox', { name: 'Message' })

    // Holding Ctrl+Shift queues the draft with alternate intent and spends the hold so another Enter in the same hold does not steer.
    dispatchKey(editor, 'keydown', { key: 'Control', ctrlKey: true })
    dispatchKey(editor, 'keydown', { key: 'Shift', ctrlKey: true, shiftKey: true })
    dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true, shiftKey: true })
    dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true, shiftKey: true })
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledWith({ alternate: true }, 'follow-up')
    expect(steerHead).not.toHaveBeenCalled()

    // On the emptied composer, plain Ctrl+Enter is normal send (nothing to send) and must NOT steer the head card.
    dispatchKey(editor, 'keyup', { key: 'Shift', ctrlKey: true })
    dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true })
    expect(steerHead).not.toHaveBeenCalled()

    // Re-pressing Shift+Ctrl+Enter on the empty composer steers the head card once.
    dispatchKey(editor, 'keydown', { key: 'Shift', ctrlKey: true, shiftKey: true })
    dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true, shiftKey: true })
    dispatchKey(editor, 'keydown', { key: 'Enter', ctrlKey: true, shiftKey: true, repeat: true })
    expect(steerHead).toHaveBeenCalledTimes(1)
  })

  it('does not treat Mod+Shift+Enter as a second primary send when no alternate or steer action exists', () => {
    setConfiguredSendShortcut('mod-enter')
    const onSend = vi.fn()
    render(<ComposerHarness initialDraft="bot comment" onSend={onSend} />)
    const editor = screen.getByRole('textbox', { name: 'Message' })

    const shiftedChord = dispatchKey(editor, 'keydown', {
      key: 'Enter',
      ctrlKey: true,
      shiftKey: true
    })
    expect(shiftedChord.defaultPrevented).toBe(true)
    expect(onSend).not.toHaveBeenCalled()
  })

  it('leaves plain Enter unblocked when an open bot chat drill list is empty in mod-enter mode', () => {
    const emptyBotPicker: NativeChatBotChatPicker = {
      selfId: 'bot-self',
      offers: () => true,
      watch: noop,
      prefetch: noop,
      view: noop,
      shown: { botId: 'bot-self', name: 'Self', avatar: null, chats: { status: 'loading' } },
      retry: noop,
      token: () => '@bot-self',
      pick: () => ({ state: 'ok' }),
      title: () => null
    }
    function BotDrillHarness(): React.JSX.Element {
      const [draft, setDraft] = useState('@self')
      const [caret, setCaret] = useState(5)
      const drill = useNativeChatMentionChatDrill({
        picker: emptyBotPicker,
        draft,
        caret,
        mentionOpen: true,
        mentionQuery: 'self',
        complete: noop
      })
      const onKeyDown = useNativeChatComposerKeyDown({
        autocomplete: { mode: 'mention', query: 'self', triggerKey: '@:0' },
        mentionFiles: drill.open
          ? NO_FILES
          : { files: ['self', 'src/index.ts'], loading: false, failed: false },
        completeMention: completeMentionSpy,
        mentionKey: (event) => drill.onKey(event, 'bot-self'),
        activeSuggestion: 0,
        draft,
        isComposing: () => false,
        completePickerItem: noop,
        dispatchPickerCommand: noop,
        dismissPicker: noop,
        send: sendSpy,
        setActiveSuggestion: noop,
        setDraft,
        setCaret
      })
      return (
        <textarea aria-label="Bot message" value={draft} onChange={noop} onKeyDown={onKeyDown} />
      )
    }

    const completeMentionSpy = vi.fn()
    const sendSpy = vi.fn()
    setConfiguredSendShortcut('mod-enter')
    render(<BotDrillHarness />)
    const editor = screen.getByRole('textbox', { name: 'Bot message' })

    // First Enter opens the self-bot's chat drill (currently loading / empty).
    expect(dispatchKey(editor, 'keydown', { key: 'Enter' }).defaultPrevented).toBe(true)

    // With the bot chat list empty in mod-enter mode, Tab stays captured, while plain Enter falls through for a newline without picking a file or sending.
    expect(dispatchKey(editor, 'keydown', { key: 'Tab' }).defaultPrevented).toBe(true)
    expect(dispatchKey(editor, 'keydown', { key: 'Enter' }).defaultPrevented).toBe(false)
    expect(completeMentionSpy).not.toHaveBeenCalled()
    expect(sendSpy).not.toHaveBeenCalled()

    // In default enter mode, plain Enter on the empty drill stays captured so it cannot send early.
    act(() => {
      setConfiguredSendShortcut('enter')
    })
    expect(dispatchKey(editor, 'keydown', { key: 'Enter' }).defaultPrevented).toBe(true)
    expect(sendSpy).not.toHaveBeenCalled()
  })
})
