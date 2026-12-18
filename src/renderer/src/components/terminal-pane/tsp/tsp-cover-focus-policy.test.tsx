// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { isCopyChord, useTspCoverFocusPolicy } from './tsp-cover-focus-policy'

function makeTerminal() {
  const textarea = document.createElement('textarea')
  document.body.append(textarea)
  const keydowns: string[] = []
  textarea.addEventListener('keydown', (event) => keydowns.push(event.key))
  return {
    textarea,
    keydowns,
    focus: vi.fn(() => textarea.focus()),
    input: vi.fn()
  }
}

function Cover({ terminal }: { terminal: ReturnType<typeof makeTerminal> }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useTspCoverFocusPolicy(ref, terminal, false)
  return (
    <div ref={ref}>
      <p data-testid="text">transcript text</p>
      <div data-testid="blank" />
      <button type="button" data-testid="button" onMouseDown={(e) => e.preventDefault()}>
        go
      </button>
    </div>
  )
}

afterEach(() => {
  cleanup()
  document.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
})

describe('useTspCoverFocusPolicy', () => {
  it('returns focus to xterm on presses outside text', () => {
    const terminal = makeTerminal()
    const view = render(<Cover terminal={terminal} />)
    const blank = view.getByTestId('blank')
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
    blank.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    expect(terminal.focus).toHaveBeenCalledTimes(1)
  })

  it('lets presses on text start a selection', () => {
    const terminal = makeTerminal()
    const view = render(<Cover terminal={terminal} />)
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })
    view.getByTestId('text').dispatchEvent(press)
    expect(press.defaultPrevented).toBe(false)
    expect(terminal.focus).not.toHaveBeenCalled()
  })

  it('sends the next typed key to xterm when focus fell to the page after a selection', () => {
    const terminal = makeTerminal()
    const view = render(<Cover terminal={terminal} />)
    const text = view.getByTestId('text')
    const range = document.createRange()
    range.selectNodeContents(text)
    document.getSelection()?.addRange(range)
    document.body.focus()
    const typed = new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true })
    document.body.dispatchEvent(typed)
    expect(typed.defaultPrevented).toBe(true)
    expect(terminal.input).toHaveBeenCalledWith('x', true)
    terminal.textarea.blur()
    document.getSelection()?.addRange(range)
    document.body.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
    expect(terminal.keydowns).toEqual(['Enter'])
  })

  it('leaves the copy chord to the browser while text is selected', () => {
    const terminal = makeTerminal()
    const view = render(<Cover terminal={terminal} />)
    const range = document.createRange()
    range.selectNodeContents(view.getByTestId('text'))
    document.getSelection()?.addRange(range)
    const copy = new KeyboardEvent('keydown', {
      key: 'c',
      code: 'KeyC',
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    })
    document.body.dispatchEvent(copy)
    expect(copy.defaultPrevented).toBe(false)
    expect(terminal.focus).not.toHaveBeenCalled()
  })

  it('moves focus to xterm and keeps the native paste of a paste chord nothing there handled', () => {
    const terminal = makeTerminal()
    const view = render(<Cover terminal={terminal} />)
    const range = document.createRange()
    range.selectNodeContents(view.getByTestId('text'))
    document.getSelection()?.addRange(range)
    const paste = new KeyboardEvent('keydown', {
      key: 'v',
      code: 'KeyV',
      ctrlKey: true,
      bubbles: true,
      cancelable: true
    })
    document.body.dispatchEvent(paste)
    expect(paste.defaultPrevented).toBe(false)
    expect(terminal.focus).toHaveBeenCalledTimes(1)
  })
})

describe('isCopyChord', () => {
  const key = (init: Partial<KeyboardEvent>) => ({
    key: 'c',
    code: 'KeyC',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    ...init
  })
  it('uses Cmd on macOS and Ctrl (or Ctrl+Shift, Ctrl+Insert) elsewhere', () => {
    expect(isCopyChord(key({ metaKey: true }), true)).toBe(true)
    expect(isCopyChord(key({ ctrlKey: true }), true)).toBe(false)
    expect(isCopyChord(key({ ctrlKey: true }), false)).toBe(true)
    expect(isCopyChord(key({ ctrlKey: true, shiftKey: true }), false)).toBe(true)
    expect(isCopyChord(key({ key: 'Insert', code: 'Insert', ctrlKey: true }), false)).toBe(true)
    expect(isCopyChord(key({}), false)).toBe(false)
  })
})
