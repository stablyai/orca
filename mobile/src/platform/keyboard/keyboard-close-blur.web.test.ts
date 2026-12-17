// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', async () => {
  const { default: Keyboard }: { default: unknown } =
    // @ts-expect-error TS7016: react-native-web ships no type declarations.
    await import('react-native-web/dist/exports/Keyboard')
  return { Keyboard, Platform: { OS: 'web' } }
})

import { startBlurringOnKeyboardClose } from './keyboard-close-blur.web'
import { publishShellKeyboardSource } from './keyboard-occlusion.web'
import { keepTextFocusThroughTaps } from './keyboard-persisting-taps'

const { default: TextInputState }: { default: { focusTextInput: (node: HTMLElement) => void } } =
  // @ts-expect-error TS7016: react-native-web ships no type declarations.
  await import('react-native-web/dist/modules/TextInputState')

const ANDROID = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36'

let shellHeight = 0
const shellListeners = new Set<(height: number) => void>()
const cleanups: (() => void)[] = []

function shellReports(height: number): void {
  shellHeight = height
  for (const listener of shellListeners) {
    listener(height)
  }
}

function mountAndroidInput(initialValue = ''): HTMLInputElement {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: ANDROID })
  const field = document.createElement('input')
  field.value = initialValue
  document.body.append(field)
  TextInputState.focusTextInput(field)
  cleanups.push(startBlurringOnKeyboardClose())
  shellReports(300)
  return field
}

describe('startBlurringOnKeyboardClose', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    publishShellKeyboardSource({
      read: () => shellHeight,
      subscribe: (listener) => {
        shellListeners.add(listener)
        return () => shellListeners.delete(listener)
      }
    })
  })

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
    vi.useRealTimers()
    shellListeners.clear()
    shellHeight = 0
    publishShellKeyboardSource(null)
    document.body.replaceChildren()
  })

  it('blurs immediately on a non-interactive surface after Back (or already held when Back lands), bypassing keepsKeyboard', () => {
    const field = mountAndroidInput()
    const surface = document.createElement('div')
    document.body.append(surface)
    cleanups.push(keepTextFocusThroughTaps(surface, 'always'))

    shellReports(0)
    vi.advanceTimersByTime(150)
    const event = new PointerEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'touch',
      clientX: 120,
      clientY: 300
    })
    surface.dispatchEvent(event)
    expect(document.activeElement).not.toBe(field)
    expect(event.defaultPrevented).toBe(false)

    // Pointer already down on the scroll surface before the shell delivers keyboardInset=0.
    TextInputState.focusTextInput(field)
    shellReports(300)
    surface.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, clientX: 120, clientY: 300 })
    )
    shellReports(0)
    expect(document.activeElement).not.toBe(field)
  })

  it('keeps focus through a button press and wobble, then blurs on drag past slop or pointercancel', () => {
    const field = mountAndroidInput()
    const row = document.createElement('div')
    row.setAttribute('role', 'button')
    row.setAttribute('tabindex', '0')
    document.body.append(row)

    shellReports(0)
    vi.advanceTimersByTime(150)

    row.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 100, clientY: 200 })
    )
    row.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 100, clientY: 212 })
    )
    expect(document.activeElement).toBe(field)

    row.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 100, clientY: 230 })
    )
    expect(document.activeElement).not.toBe(field)

    TextInputState.focusTextInput(field)
    shellReports(300)
    shellReports(0)
    row.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, clientX: 100, clientY: 200 })
    )
    row.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 2 }))
    expect(document.activeElement).not.toBe(field)

    // A stationary tap spanning the 1 s timer stays focused through release, then blurs after activation.
    TextInputState.focusTextInput(field)
    shellReports(300)
    shellReports(0)
    vi.advanceTimersByTime(950)
    row.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, clientX: 100, clientY: 200 })
    )
    vi.advanceTimersByTime(100)
    expect(document.activeElement).toBe(field)
    row.dispatchEvent(
      new PointerEvent('pointerup', { bubbles: true, pointerId: 3, clientX: 100, clientY: 200 })
    )
    expect(document.activeElement).toBe(field)
    vi.advanceTimersByTime(0)
    expect(document.activeElement).not.toBe(field)
  })

  it('cancels stale pendingBlur when the field blurs and refocuses before onShow arrives', () => {
    const field = mountAndroidInput()
    shellReports(0)
    vi.advanceTimersByTime(850)

    // Keyboard toggle button blurs and refocuses the same field; onShow arrives after the original 1 s mark.
    field.blur()
    TextInputState.focusTextInput(field)
    vi.advanceTimersByTime(300)
    expect(document.activeElement).toBe(field)
  })

  it('blurs contenteditable editors and discards cancelled edge-swipe touches over non-empty fields', () => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: ANDROID })
    const editor = document.createElement('div')
    editor.contentEditable = 'true'
    editor.tabIndex = 0
    const field = document.createElement('input')
    field.value = 'hello'
    document.body.append(editor, field)
    cleanups.push(startBlurringOnKeyboardClose())

    editor.focus()
    shellReports(300)
    shellReports(0)
    vi.advanceTimersByTime(1000)
    expect(document.activeElement).not.toBe(editor)

    // Newline-only contenteditable (<p><br></p><p><br></p>) is non-empty, so a tap-hide reopens it.
    editor.innerHTML = '<p><br></p><p><br></p>'
    editor.focus()
    shellReports(300)
    editor.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 4 }))
    shellReports(0)
    vi.advanceTimersByTime(50)
    expect(document.activeElement).toBe(editor)

    TextInputState.focusTextInput(field)
    shellReports(300)
    field.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, clientX: 4, clientY: 400 })
    )
    field.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 3 }))
    shellReports(0)
    vi.advanceTimersByTime(1000)
    expect(document.activeElement).not.toBe(field)
  })

  it('preserves focus for in-field drags, voice IME switches, and hardware keyboard scrolling', () => {
    const field = mountAndroidInput()
    const surface = document.createElement('div')
    document.body.append(surface)

    shellReports(0)
    field.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, clientX: 20, clientY: 20 })
    )
    field.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerId: 1, clientX: 80, clientY: 20 })
    )
    expect(document.activeElement).toBe(field)

    vi.advanceTimersByTime(250)
    shellReports(220)
    vi.advanceTimersByTime(5000)
    expect(document.activeElement).toBe(field)

    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true }))
    shellReports(0)
    surface.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, pointerId: 2, clientX: 50, clientY: 50 })
    )
    vi.advanceTimersByTime(5000)
    expect(document.activeElement).toBe(field)
  })
})
