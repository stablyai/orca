// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createImeEnterGestureOwnership } from './ime-composition-keyboard-event'

const originalUserAgent = navigator.userAgent

function setUserAgent(userAgent: string): void {
  Object.defineProperty(navigator, 'userAgent', {
    value: userAgent,
    configurable: true
  })
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => queueMicrotask(resolve))
}

function makeTarget(): HTMLDivElement {
  const el = document.createElement('div')
  document.body.appendChild(el)
  return el
}

function keyDownEvent(overrides: {
  key?: string
  code?: string
  keyCode?: number
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  repeat?: boolean
  isComposing?: boolean
  timeStamp?: number
}) {
  const isComposing = overrides.isComposing ?? false
  const keyCode = overrides.keyCode ?? (isComposing ? 229 : 13)
  return {
    key: overrides.key ?? 'Enter',
    code: overrides.code ?? 'Enter',
    keyCode,
    altKey: overrides.altKey ?? false,
    ctrlKey: overrides.ctrlKey ?? false,
    metaKey: overrides.metaKey ?? false,
    shiftKey: overrides.shiftKey ?? false,
    repeat: overrides.repeat ?? false,
    timeStamp: overrides.timeStamp ?? 1000,
    nativeEvent: { isComposing, keyCode }
  }
}

describe('createImeEnterGestureOwnership', () => {
  afterEach(() => {
    setUserAgent(originalUserAgent)
    document.body.innerHTML = ''
  })

  it('replays Cmd+Enter, Cmd+Alt+Enter and Cmd+Shift+Enter once after a Hangul commit on macOS', async () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    const target = makeTarget()
    const replayed: { key: string; metaKey: boolean; altKey: boolean; shiftKey: boolean }[] = []
    const ime = createImeEnterGestureOwnership()

    target.addEventListener('keydown', (event) => {
      if (ime.ownsKeyDown(event)) {
        return
      }
      replayed.push({
        key: event.key,
        metaKey: event.metaKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey
      })
    })

    for (const chord of [
      { metaKey: true, altKey: false, shiftKey: false },
      { metaKey: true, altKey: true, shiftKey: false },
      { metaKey: true, altKey: false, shiftKey: true }
    ]) {
      ime.setComposing(true)
      expect(ime.ownsKeyDown(keyDownEvent({ ...chord, isComposing: true, timeStamp: 100 }))).toBe(
        true
      )
      const replay = ime.onCompositionEnd({ data: '화', target, timeStamp: 101 })
      expect(replay).toBeTypeOf('function')
      replay?.()
      await flushMicrotasks()
    }

    expect(replayed).toEqual([
      { key: 'Enter', metaKey: true, altKey: false, shiftKey: false },
      { key: 'Enter', metaKey: true, altKey: true, shiftKey: false },
      { key: 'Enter', metaKey: true, altKey: false, shiftKey: true }
    ])
  })

  it('replays Ctrl+Enter (explicit Enter/NumpadEnter Process/229) on non-macOS and ignores Ctrl+Enter on macOS or unknown Process codes', async () => {
    const target = makeTarget()
    const replayed: { ctrlKey: boolean; metaKey: boolean }[] = []
    target.addEventListener('keydown', (event) => {
      replayed.push({ ctrlKey: event.ctrlKey, metaKey: event.metaKey })
    })

    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    const macIme = createImeEnterGestureOwnership()
    macIme.setComposing(true)
    expect(macIme.ownsKeyDown(keyDownEvent({ ctrlKey: true, isComposing: true }))).toBe(true)
    expect(macIme.onCompositionEnd({ data: '화', target, timeStamp: 1001 })).toBeUndefined()

    setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')
    const winIme = createImeEnterGestureOwnership()
    winIme.setComposing(true)
    expect(
      winIme.ownsKeyDown(
        keyDownEvent({ key: 'Process', code: 'Unidentified', ctrlKey: true, isComposing: true })
      )
    ).toBe(true)
    expect(winIme.onCompositionEnd({ data: '한', target, timeStamp: 1001 })).toBeUndefined()

    winIme.setComposing(true)
    expect(
      winIme.ownsKeyDown(
        keyDownEvent({ key: 'Process', code: 'Enter', ctrlKey: true, isComposing: true })
      )
    ).toBe(true)
    winIme.onCompositionEnd({ data: '한', target, timeStamp: 1001 })?.()
    await flushMicrotasks()

    expect(replayed).toEqual([{ ctrlKey: true, metaKey: false }])
  })

  it('never replays candidate-IME commits (Japanese, Chinese, Hanja) or plain/Shift Enter', () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    const target = makeTarget()
    const ime = createImeEnterGestureOwnership()

    for (const committed of ['にほんご', '日本語', 'nihao', '你好', '漢', '']) {
      ime.setComposing(true)
      ime.ownsKeyDown(keyDownEvent({ metaKey: true, isComposing: true, timeStamp: 200 }))
      expect(ime.onCompositionEnd({ data: committed, target, timeStamp: 201 })).toBeUndefined()
    }

    for (const plain of [{ shiftKey: false }, { shiftKey: true }]) {
      ime.setComposing(true)
      ime.ownsKeyDown(keyDownEvent({ ...plain, isComposing: true, timeStamp: 200 }))
      expect(ime.onCompositionEnd({ data: '화', target, timeStamp: 201 })).toBeUndefined()
    }
  })

  it('absorbs an immediate OS redispatch without blocking a later Cmd+Enter, and cancels on blur or another key', async () => {
    setUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')
    const target = makeTarget()
    const replayed: string[] = []
    const ime = createImeEnterGestureOwnership()

    target.addEventListener('keydown', (event) => {
      if (!ime.ownsKeyDown(event)) {
        replayed.push(event.key)
      }
    })

    ime.setComposing(true)
    ime.ownsKeyDown(keyDownEvent({ metaKey: true, isComposing: true, timeStamp: 500 }))
    ime.onCompositionEnd({ data: '화', target, timeStamp: 501 })?.()
    await flushMicrotasks()
    expect(replayed).toEqual(['Enter'])

    const redispatch = new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      metaKey: true,
      cancelable: true
    })
    Object.defineProperty(redispatch, 'timeStamp', { value: 502 })
    target.dispatchEvent(redispatch)
    expect(redispatch.defaultPrevented).toBe(true)
    expect(replayed).toEqual(['Enter'])

    expect(
      ime.ownsKeyDown(keyDownEvent({ metaKey: true, isComposing: false, timeStamp: 650 }))
    ).toBe(false)

    // Typing another key before compositionend cancels the pending chord.
    ime.setComposing(true)
    ime.ownsKeyDown(keyDownEvent({ metaKey: true, isComposing: true, timeStamp: 700 }))
    ime.ownsKeyDown(keyDownEvent({ key: 'Backspace', code: 'Backspace', timeStamp: 705 }))
    expect(ime.onCompositionEnd({ data: '화', target, timeStamp: 710 })).toBeUndefined()

    // Resetting (blur) before the microtask runs cancels a scheduled replay.
    ime.setComposing(true)
    ime.ownsKeyDown(keyDownEvent({ metaKey: true, isComposing: true, timeStamp: 750 }))
    ime.onCompositionEnd({ data: '화', target, timeStamp: 751 })?.()
    ime.reset()
    await flushMicrotasks()
    expect(replayed).toEqual(['Enter'])
  })
})
