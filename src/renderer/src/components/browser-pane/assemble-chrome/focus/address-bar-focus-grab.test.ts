// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ADDRESS_BAR_FOCUS_FRAMES,
  ADDRESS_BAR_FOCUS_WAIT_FRAMES,
  runAddressBarFocusGrab
} from './address-bar-focus-grab'

type PendingFrame = { id: number; callback: FrameRequestCallback; cancelled: boolean }

let frames: PendingFrame[] = []
let nextFrameId = 1

function flushFrame(): void {
  const due = frames
  frames = []
  for (const frame of due) {
    if (!frame.cancelled) {
      frame.callback(0)
    }
  }
}

function focusableInput(): HTMLInputElement {
  const input = document.createElement('input')
  document.body.appendChild(input)
  return input
}

beforeEach(() => {
  frames = []
  nextFrameId = 1
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = nextFrameId++
    frames.push({ id, callback, cancelled: false })
    return id
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
    const frame = frames.find((entry) => entry.id === id)
    if (frame) {
      frame.cancelled = true
    }
  })
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('runAddressBarFocusGrab', () => {
  it('keeps waiting for a bar that is not focusable yet, then holds the short theft guard', () => {
    // Detached input: focus() cannot land while the pane is still mounting.
    const input = document.createElement('input')
    const onEnd = vi.fn()
    const cancel = runAddressBarFocusGrab({
      focusBar: () => {
        input.focus()
        return document.activeElement === input
      },
      getInput: () => input,
      onEnd
    })
    for (let frame = 0; frame < ADDRESS_BAR_FOCUS_FRAMES + 4; frame += 1) {
      flushFrame()
    }
    expect(onEnd).not.toHaveBeenCalled()
    expect(frames.length).toBe(1)

    document.body.appendChild(input)
    flushFrame()
    expect(document.activeElement).toBe(input)
    expect(onEnd).not.toHaveBeenCalled()

    input.blur()
    flushFrame()
    expect(document.activeElement).toBe(input)
    expect(onEnd).not.toHaveBeenCalled()

    for (let frame = 0; frame < ADDRESS_BAR_FOCUS_FRAMES; frame += 1) {
      flushFrame()
    }
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(frames.length).toBe(0)
    cancel()
    expect(onEnd).toHaveBeenCalledTimes(1)
  })

  it('gives focus that lands late the full theft guard', () => {
    const input = document.createElement('input')
    const onEnd = vi.fn()
    runAddressBarFocusGrab({
      focusBar: () => {
        input.focus()
        return document.activeElement === input
      },
      getInput: () => input,
      onEnd
    })
    // Longer than the post-focus guard: the wait must not spend it.
    for (let frame = 0; frame < ADDRESS_BAR_FOCUS_FRAMES + 4; frame += 1) {
      flushFrame()
    }
    document.body.appendChild(input)
    flushFrame()
    expect(document.activeElement).toBe(input)
    expect(onEnd).not.toHaveBeenCalled()

    input.blur()
    flushFrame()
    expect(document.activeElement).toBe(input)
    expect(onEnd).not.toHaveBeenCalled()

    for (let frame = 0; frame < ADDRESS_BAR_FOCUS_FRAMES; frame += 1) {
      flushFrame()
    }
    expect(onEnd).toHaveBeenCalledTimes(1)
  })

  it('gives up after the wait budget when the bar never takes focus', () => {
    const input = document.createElement('input')
    const onEnd = vi.fn()
    runAddressBarFocusGrab({
      focusBar: () => {
        input.focus()
        return document.activeElement === input
      },
      getInput: () => input,
      onEnd
    })
    for (let frame = 0; frame < ADDRESS_BAR_FOCUS_WAIT_FRAMES; frame += 1) {
      flushFrame()
    }
    expect(onEnd).toHaveBeenCalledTimes(1)
    expect(frames.length).toBe(0)
  })

  it('stops waiting when the user presses or types before the bar takes focus', () => {
    const input = document.createElement('input')
    const onEnd = vi.fn()
    runAddressBarFocusGrab({ focusBar: () => false, getInput: () => input, onEnd })
    flushFrame()
    window.dispatchEvent(new Event('pointerdown'))
    expect(onEnd).toHaveBeenCalledTimes(1)
    flushFrame()
    expect(frames.length).toBe(0)

    const secondEnd = vi.fn()
    runAddressBarFocusGrab({ focusBar: () => false, getInput: () => input, onEnd: secondEnd })
    flushFrame()
    window.dispatchEvent(new Event('keydown'))
    expect(secondEnd).toHaveBeenCalledTimes(1)
    flushFrame()
    expect(frames.length).toBe(0)
  })

  it('keeps the short theft guard after the bar took focus, even when keys are pressed', () => {
    const input = focusableInput()
    const onEnd = vi.fn()
    runAddressBarFocusGrab({
      focusBar: () => {
        input.focus()
        return document.activeElement === input
      },
      getInput: () => input,
      onEnd
    })
    expect(document.activeElement).toBe(input)
    window.dispatchEvent(new Event('keydown'))
    expect(onEnd).not.toHaveBeenCalled()

    for (let frame = 0; frame < ADDRESS_BAR_FOCUS_FRAMES; frame += 1) {
      flushFrame()
    }
    expect(onEnd).toHaveBeenCalledTimes(1)
  })
})
