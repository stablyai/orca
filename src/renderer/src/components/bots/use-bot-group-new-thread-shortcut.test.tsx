// @vitest-environment happy-dom
import { useRef } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const shortcutState = vi.hoisted(
  (): { platform: NodeJS.Platform; store: { keybindings: Record<string, string[]> } } => ({
    platform: 'darwin',
    store: { keybindings: {} }
  })
)

vi.mock('@/lib/keyboard/shortcut-platform', () => ({
  getShortcutPlatform: () => shortcutState.platform
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => shortcutState.store }
}))

import { useBotGroupNewThreadShortcut } from './use-bot-group-new-thread-shortcut'

function Room({
  enabled = true,
  onNewThread
}: {
  enabled?: boolean
  onNewThread: () => void
}): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  useBotGroupNewThreadShortcut(root, enabled, onNewThread)
  return (
    <>
      <div data-testid="room" ref={root}>
        <div data-testid="prompt" data-native-chat-prompt-editor="true" contentEditable />
        <input data-testid="input" />
        <button data-testid="button" type="button">
          New thread
        </button>
      </div>
      <div data-testid="outside">Outside</div>
    </>
  )
}

function press(
  target: EventTarget,
  init: KeyboardEventInit = {},
  modifierState: (key: string) => boolean = () => false
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'n',
    code: 'KeyN',
    bubbles: true,
    cancelable: true,
    ...init
  })
  // happy-dom's synthetic getModifierState reports AltGraph held unless overridden.
  Object.defineProperty(event, 'getModifierState', { value: modifierState })
  act(() => {
    target.dispatchEvent(event)
  })
  return event
}

const MAC_DEFAULT = { metaKey: true, altKey: true }

afterEach(() => {
  cleanup()
  shortcutState.platform = 'darwin'
  shortcutState.store.keybindings = {}
})

describe('useBotGroupNewThreadShortcut', () => {
  it('dispatches Cmd+Option+N inside the room and swallows the key', () => {
    const onNewThread = vi.fn()
    render(<Room onNewThread={onNewThread} />)
    const parentBubble = vi.fn()
    document.addEventListener('keydown', parentBubble)

    const event = press(screen.getByTestId('button'), MAC_DEFAULT)

    expect(onNewThread).toHaveBeenCalledOnce()
    expect(event.defaultPrevented).toBe(true)
    expect(parentBubble).not.toHaveBeenCalled()
    document.removeEventListener('keydown', parentBubble)
  })

  it('ignores keys outside the room, when disabled, and when enabled changes', () => {
    const onNewThread = vi.fn()
    const view = render(<Room onNewThread={onNewThread} />)
    expect(press(screen.getByTestId('outside'), MAC_DEFAULT).defaultPrevented).toBe(false)
    expect(onNewThread).not.toHaveBeenCalled()

    view.rerender(<Room enabled={false} onNewThread={onNewThread} />)
    expect(press(screen.getByTestId('room'), MAC_DEFAULT).defaultPrevented).toBe(false)
    expect(onNewThread).not.toHaveBeenCalled()

    view.rerender(<Room onNewThread={onNewThread} />)
    press(screen.getByTestId('room'), MAC_DEFAULT)
    expect(onNewThread).toHaveBeenCalledOnce()
  })

  it('leaves IME-owned, composed, and already-prevented events alone', () => {
    const onNewThread = vi.fn()
    render(<Room onNewThread={onNewThread} />)

    const composing = press(screen.getByTestId('room'), { ...MAC_DEFAULT, isComposing: true })
    expect(onNewThread).not.toHaveBeenCalled()
    expect(composing.defaultPrevented).toBe(false)

    const process = press(screen.getByTestId('room'), { ...MAC_DEFAULT, key: 'Process' })
    expect(onNewThread).not.toHaveBeenCalled()
    expect(process.defaultPrevented).toBe(false)

    const dead = press(screen.getByTestId('input'), { ...MAC_DEFAULT, key: 'Dead' })
    expect(onNewThread).not.toHaveBeenCalled()
    expect(dead.defaultPrevented).toBe(false)

    const altGraph = press(screen.getByTestId('room'), MAC_DEFAULT, (key) => key === 'AltGraph')
    expect(onNewThread).not.toHaveBeenCalled()
    expect(altGraph.defaultPrevented).toBe(false)

    const prevented = new KeyboardEvent('keydown', {
      key: 'n',
      code: 'KeyN',
      bubbles: true,
      cancelable: true,
      ...MAC_DEFAULT
    })
    Object.defineProperty(prevented, 'getModifierState', { value: () => false })
    prevented.preventDefault()
    act(() => {
      screen.getByTestId('room').dispatchEvent(prevented)
    })
    expect(onNewThread).not.toHaveBeenCalled()
  })

  it('yields text-producing rebinds in editable targets', () => {
    const onNewThread = vi.fn()
    shortcutState.store.keybindings = { 'botGroup.newThread': ['Alt+N'] }
    render(<Room onNewThread={onNewThread} />)

    const inputEvent = press(screen.getByTestId('input'), { altKey: true })
    expect(onNewThread).not.toHaveBeenCalled()
    expect(inputEvent.defaultPrevented).toBe(false)

    press(screen.getByTestId('room'), { altKey: true })
    expect(onNewThread).toHaveBeenCalledOnce()
  })

  it('leaves a composer editing chord bound to New thread with the prompt, but fires it outside', () => {
    const onNewThread = vi.fn()
    shortcutState.store.keybindings = { 'botGroup.newThread': ['Mod+A'] }
    const view = render(<Room onNewThread={onNewThread} />)

    const selectAll = press(screen.getByTestId('prompt'), {
      key: 'a',
      code: 'KeyA',
      metaKey: true
    })
    expect(onNewThread).not.toHaveBeenCalled()
    expect(selectAll.defaultPrevented).toBe(false)

    press(screen.getByTestId('button'), { key: 'a', code: 'KeyA', metaKey: true })
    expect(onNewThread).toHaveBeenCalledOnce()

    shortcutState.store.keybindings = {}
    view.rerender(<Room onNewThread={onNewThread} />)
    press(screen.getByTestId('prompt'), MAC_DEFAULT)
    expect(onNewThread).toHaveBeenCalledTimes(2)
  })

  it('swallows held repeats without starting another thread and respects unbinding', () => {
    const onNewThread = vi.fn()
    const view = render(<Room onNewThread={onNewThread} />)

    const repeat = press(screen.getByTestId('room'), { ...MAC_DEFAULT, repeat: true })
    expect(repeat.defaultPrevented).toBe(true)
    expect(onNewThread).not.toHaveBeenCalled()

    shortcutState.store.keybindings = { 'botGroup.newThread': [] }
    view.rerender(<Room onNewThread={onNewThread} />)
    expect(press(screen.getByTestId('room'), MAC_DEFAULT).defaultPrevented).toBe(false)
    expect(onNewThread).not.toHaveBeenCalled()
  })

  it('matches user-rebound Mod chords with the platform spelling on Windows and Linux', () => {
    const onNewThread = vi.fn()
    shortcutState.platform = 'linux'
    shortcutState.store.keybindings = { 'botGroup.newThread': ['Mod+N'] }
    render(<Room onNewThread={onNewThread} />)

    press(screen.getByTestId('room'), { ctrlKey: true })
    expect(onNewThread).toHaveBeenCalledOnce()
  })
})
