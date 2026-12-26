// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { useImperativeHandle, useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getKeybindingDefinition } from '../../../../../../shared/keybindings/definitions'
import { bindingsOverlap } from '../../../../../../shared/keybindings/effective'
import { findKeybindingConflicts } from '../../../../../../shared/keybindings/formatting'
import type { KeybindingPlatform } from '../../../../../../shared/keybindings/types'
import { localizedKeybindingTitle } from '../../../settings/shortcuts/keybinding-title-copy'
import type { NativeChatMessageListHandle } from '../../messages/actions/use-native-chat-reveal-latest'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '../../subagents/native-chat-open-subagent'
import {
  useNativeChatAssistantResponseJump,
  useNativeChatAssistantResponseShortcuts
} from './use-native-chat-assistant-response-shortcuts'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'

vi.mock('@/store', async () => {
  const { create } = await import('zustand')
  return { useAppStore: create(() => ({ keybindings: {} })) }
})

vi.mock('@/lib/keyboard/shortcut-platform', () => ({
  getShortcutPlatform: () => 'darwin'
}))

afterEach(() => {
  cleanup()
  useAppStore.setState({ keybindings: {} })
  vi.restoreAllMocks()
})

function dispatchKey(
  target: EventTarget,
  init: KeyboardEventInit & { keyCode?: number }
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init
  })
  // happy-dom aliases getModifierState('AltGraph') to altKey, unlike Chromium where Option/Alt is not AltGr.
  const baseGetModifierState = event.getModifierState.bind(event)
  event.getModifierState = (key: string) =>
    key === 'AltGraph' ? Boolean(init.modifierAltGraph) : baseGetModifierState(key)
  if (init.keyCode !== undefined) {
    Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  }
  target.dispatchEvent(event)
  return event
}

function Harness({
  enabled = true,
  showSubagentSheet = false,
  onJump
}: {
  enabled?: boolean
  showSubagentSheet?: boolean
  onJump: (direction: 'previous' | 'next') => boolean
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const transcriptRef = useRef<Pick<NativeChatMessageListHandle, 'jumpAssistantResponse'> | null>(
    null
  )
  useImperativeHandle(transcriptRef, () => ({ jumpAssistantResponse: onJump }), [onJump])
  useNativeChatAssistantResponseShortcuts(enabled, rootRef, transcriptRef)
  return (
    <div ref={rootRef} data-testid="chat-root" tabIndex={-1}>
      <textarea aria-label="Chat composer" defaultValue="unsent draft" />
      {showSubagentSheet ? <div {...{ [NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE]: '' }} /> : null}
    </div>
  )
}

describe('useNativeChatAssistantResponseShortcuts', () => {
  it('jumps on Mod+Alt+ArrowUp/Down inside a focused composer while keeping focus and draft text intact', () => {
    const onJump = vi.fn<(direction: 'previous' | 'next') => boolean>(() => true)
    const { getByLabelText } = render(<Harness onJump={onJump} />)
    const composer = getByLabelText('Chat composer')
    if (!(composer instanceof HTMLTextAreaElement)) {
      throw new Error('Expected composer textarea')
    }
    composer.focus()

    const up = dispatchKey(composer, {
      key: 'ArrowUp',
      code: 'ArrowUp',
      metaKey: true,
      altKey: true
    })
    expect(up.defaultPrevented).toBe(true)
    expect(onJump.mock.calls).toEqual([['previous']])
    expect(document.activeElement).toBe(composer)
    expect(composer.value).toBe('unsent draft')

    const down = dispatchKey(composer, {
      key: 'ArrowDown',
      code: 'ArrowDown',
      metaKey: true,
      altKey: true
    })
    expect(down.defaultPrevented).toBe(true)
    expect(onJump.mock.calls).toEqual([['previous'], ['next']])
    expect(document.activeElement).toBe(composer)
    expect(composer.value).toBe('unsent draft')
  })

  it('does not intercept native Mod+ArrowUp or Mod+ArrowDown', () => {
    const onJump = vi.fn<(direction: 'previous' | 'next') => boolean>(() => true)
    const { getByLabelText } = render(<Harness onJump={onJump} />)
    const composer = getByLabelText('Chat composer')
    composer.focus()

    const up = dispatchKey(composer, { key: 'ArrowUp', code: 'ArrowUp', metaKey: true })
    const down = dispatchKey(composer, { key: 'ArrowDown', code: 'ArrowDown', metaKey: true })
    expect(up.defaultPrevented).toBe(false)
    expect(down.defaultPrevented).toBe(false)
    expect(onJump).not.toHaveBeenCalled()
  })

  it('respects custom remapped keybindings and ignores printable rebound chords inside editable targets', () => {
    useAppStore.setState({
      keybindings: {
        'chat.previousAssistantResponse': ['Alt+K'],
        'chat.nextAssistantResponse': ['Mod+Shift+BracketRight']
      }
    })
    const onJump = vi.fn<(direction: 'previous' | 'next') => boolean>(() => true)
    const { getByLabelText, getByTestId } = render(<Harness onJump={onJump} />)
    const composer = getByLabelText('Chat composer')
    const root = getByTestId('chat-root')
    composer.focus()

    // Old default no longer triggers after remapping.
    const oldDefault = dispatchKey(composer, {
      key: 'ArrowUp',
      code: 'ArrowUp',
      metaKey: true,
      altKey: true
    })
    expect(oldDefault.defaultPrevented).toBe(false)

    // Printable Option+K is ignored inside the focused textarea so text entry stays intact.
    const printableInComposer = dispatchKey(composer, { key: '˚', code: 'KeyK', altKey: true })
    expect(printableInComposer.defaultPrevented).toBe(false)
    expect(onJump).not.toHaveBeenCalled()

    // Same rebound chord works on a non-editable target inside the chat root.
    root.focus()
    const printableOutsideEditor = dispatchKey(root, { key: '˚', code: 'KeyK', altKey: true })
    expect(printableOutsideEditor.defaultPrevented).toBe(true)
    expect(onJump.mock.calls).toEqual([['previous']])

    // Non-text custom chord works right inside the composer.
    composer.focus()
    const customNext = dispatchKey(composer, {
      key: ']',
      code: 'BracketRight',
      metaKey: true,
      shiftKey: true
    })
    expect(customNext.defaultPrevented).toBe(true)
    expect(onJump.mock.calls).toEqual([['previous'], ['next']])
  })

  it('ignores IME composition events, open subagent sheets, and prevents double-stepping on key repeat', () => {
    const onJump = vi.fn<(direction: 'previous' | 'next') => boolean>(() => true)
    const { getByLabelText, rerender } = render(<Harness onJump={onJump} />)
    const composer = getByLabelText('Chat composer')
    composer.focus()

    const composing = dispatchKey(composer, {
      key: 'ArrowUp',
      code: 'ArrowUp',
      metaKey: true,
      altKey: true,
      isComposing: true
    })
    const imeKeyCode = dispatchKey(composer, {
      key: 'ArrowUp',
      code: 'ArrowUp',
      metaKey: true,
      altKey: true,
      keyCode: 229
    })
    expect(composing.defaultPrevented).toBe(false)
    expect(imeKeyCode.defaultPrevented).toBe(false)
    expect(onJump).not.toHaveBeenCalled()

    const repeat = dispatchKey(composer, {
      key: 'ArrowUp',
      code: 'ArrowUp',
      metaKey: true,
      altKey: true,
      repeat: true
    })
    expect(repeat.defaultPrevented).toBe(true)
    expect(onJump).not.toHaveBeenCalled()

    rerender(<Harness onJump={onJump} showSubagentSheet />)
    const underSheet = dispatchKey(composer, {
      key: 'ArrowUp',
      code: 'ArrowUp',
      metaKey: true,
      altKey: true
    })
    expect(underSheet.defaultPrevented).toBe(false)
    expect(onJump).not.toHaveBeenCalled()
  })

  it('measures live DOM slot rows in useNativeChatAssistantResponseJump and delegates to jumpToMessage', () => {
    const jumpToMessage = vi.fn<(messageId: string) => void>()
    const slots: NativeChatTranscriptSlot[] = [
      {
        kind: 'message',
        message: {
          id: 'assistant-1',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'first response' }],
          timestamp: 1,
          source: 'transcript'
        },
        turnKey: 't1',
        activeTurnIsWorking: false,
        trailingRun: false,
        receipt: undefined,
        status: undefined,
        folded: false,
        drawsMessage: true,
        turnFolds: false,
        turnDiff: undefined,
        estimatedHeight: 120
      },
      {
        kind: 'message',
        message: {
          id: 'assistant-2',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'second response' }],
          timestamp: 2,
          source: 'transcript'
        },
        turnKey: 't2',
        activeTurnIsWorking: false,
        trailingRun: false,
        receipt: undefined,
        status: undefined,
        folded: false,
        drawsMessage: true,
        turnFolds: false,
        turnDiff: undefined,
        estimatedHeight: 120
      }
    ]
    let trigger: ((direction: 'previous' | 'next') => boolean) | null = null

    function JumpHarness(): React.JSX.Element {
      const scrollRef = useRef<HTMLDivElement | null>(null)
      const jump = useNativeChatAssistantResponseJump({
        slots,
        virtualItems: [],
        scrollRef,
        activeJumpMessageId: null,
        jumpToMessage
      })
      trigger = jump
      return (
        <div
          ref={(node) => {
            scrollRef.current = node
            if (node) {
              Object.defineProperties(node, {
                scrollHeight: { value: 1200, configurable: true },
                clientHeight: { value: 400, configurable: true }
              })
              node.scrollTop = 300
              node.getBoundingClientRect = () => new DOMRect(0, 100, 500, 400)
            }
          }}
        >
          <div data-native-chat-window="">
            <div
              data-index="0"
              ref={(node) => {
                if (node) {
                  node.getBoundingClientRect = () => new DOMRect(0, -180, 500, 120)
                }
              }}
            />
            <div
              data-index="1"
              ref={(node) => {
                if (node) {
                  node.getBoundingClientRect = () => new DOMRect(0, 40, 500, 120)
                }
              }}
            />
          </div>
        </div>
      )
    }

    render(<JumpHarness />)
    // Row 1 top is 40 - 100 = -60 (< -24): snaps to assistant-2.
    expect(trigger?.('previous')).toBe(true)
    expect(jumpToMessage.mock.calls).toEqual([['assistant-2']])
  })
})

describe('assistant response keybinding registry and conflict isolation', () => {
  it('registers both chat-scoped prompt-safe actions with localized titles and zero botItem conflicts across platforms', () => {
    const previous = getKeybindingDefinition('chat.previousAssistantResponse')
    const next = getKeybindingDefinition('chat.nextAssistantResponse')
    const botPrevious = getKeybindingDefinition('botItem.previous')
    const botNext = getKeybindingDefinition('botItem.next')

    if (!previous || !next || !botPrevious || !botNext) {
      throw new Error('Expected chat and botItem keybinding definitions to be registered')
    }

    expect(previous.scope).toBe('chat')
    expect(previous.runsInChatPrompt).toBe(true)
    expect(next.scope).toBe('chat')
    expect(next.runsInChatPrompt).toBe(true)
    expect(localizedKeybindingTitle(previous)).toBe('Previous assistant response')
    expect(localizedKeybindingTitle(next)).toBe('Next assistant response')

    const platforms: readonly KeybindingPlatform[] = ['darwin', 'linux', 'win32']
    for (const platform of platforms) {
      expect(
        bindingsOverlap(previous, 'Mod+Alt+ArrowUp', botPrevious, 'Mod+Alt+ArrowUp', platform)
      ).toBe(false)
      expect(
        bindingsOverlap(next, 'Mod+Alt+ArrowDown', botNext, 'Mod+Alt+ArrowDown', platform)
      ).toBe(false)

      const conflicts = findKeybindingConflicts(platform)
      const assistantConflicts = conflicts.filter(
        (conflict) =>
          conflict.actionIds.includes('chat.previousAssistantResponse') ||
          conflict.actionIds.includes('chat.nextAssistantResponse')
      )
      expect(assistantConflicts).toEqual([])
    }
  })
})
