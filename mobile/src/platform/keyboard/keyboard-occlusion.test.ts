import { beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => {
  type Frame = { screenX: number; screenY: number; width: number; height: number }
  type Listener = (event: { endCoordinates: Frame; duration: number }) => void
  const state: { os: 'ios' | 'android'; shown: Frame | undefined } = { os: 'ios', shown: undefined }
  const listeners = new Map<string, Listener>()
  const window = { width: 700, height: 624 }
  const insetListeners = new Set<(event: { keyboardInset: number }) => void>()
  return { state, listeners, window, insetListeners }
})

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return native.state.os
    }
  },
  Dimensions: {
    get: (area: string) => (area === 'window' ? native.window : { width: 1024, height: 1366 })
  },
  Keyboard: {
    addListener: native.listeners.set.bind(native.listeners),
    metrics: () => native.state.shown
  }
}))

vi.mock('../../../modules/orca-reserved-regions/src', () => ({
  OrcaReservedRegions: {
    addListener: (event: string, listener: (event: { keyboardInset: number }) => void) => {
      if (event === 'onKeyboardInsetChange') {
        native.insetListeners.add(listener)
      }
    }
  }
}))

function frame(screenY: number, height = 335, screenX = 0) {
  return { screenX, screenY, width: 700, height }
}

function emit(event: string, endCoordinates: ReturnType<typeof frame>): void {
  native.listeners.get(event)?.({ endCoordinates, duration: 0 })
}

function emitNativeInset(keyboardInset: number): void {
  for (const listener of native.insetListeners) {
    listener({ keyboardInset })
  }
}

function resizeWindow(height: number, keyboardInset: number): void {
  native.window.height = height
  emitNativeInset(keyboardInset)
}

async function observe(os: 'ios' | 'android') {
  native.state.os = os
  const keyboard = await import('./keyboard-occlusion')
  const reports: (number | 'hidden')[] = []
  keyboard.subscribeSoftKeyboard(
    (height) => reports.push(height),
    () => reports.push('hidden')
  )
  return { keyboard, reports }
}

beforeEach(() => {
  vi.resetModules()
  native.listeners.clear()
  native.insetListeners.clear()
  native.window.height = 624
  native.state.shown = undefined
})

// #78142: in a resized iPad window the keyboard can sit partly or fully outside the app.
describe('soft keyboard overlap with the app window', () => {
  it.each([
    { where: 'docked at the window bottom', shown: frame(289), overlap: 335 },
    { where: 'partly below the window', shown: frame(500), overlap: 124 },
    { where: 'below the window', shown: frame(645), overlap: 0 },
    { where: 'beside the window', shown: frame(289, 335, 700), overlap: 0 },
    { where: 'floating inside the window', shown: frame(100), overlap: 335 }
  ])('reports $overlap when $where', async ({ shown, overlap }) => {
    const { keyboard, reports } = await observe('ios')
    native.state.shown = shown
    emit('keyboardWillShow', shown)
    emit('keyboardWillChangeFrame', shown)
    emit('keyboardDidShow', shown)
    expect(reports).toEqual([overlap])
    expect(keyboard.currentSoftKeyboardHeight()).toBe(overlap)
    expect(keyboard.measuredSoftKeyboardHeight()).toBe(335)
  })

  it('drops the lift when a docked keyboard moves outside, and stays hidden after a hide', async () => {
    const { reports } = await observe('ios')
    emit('keyboardWillShow', frame(289))
    emit('keyboardWillChangeFrame', frame(645))
    emitNativeInset(0)
    emit('keyboardWillHide', frame(645))
    emit('keyboardWillChangeFrame', frame(289))
    emitNativeInset(335)
    expect(reports).toEqual([335, 0, 'hidden'])
  })

  // Event orders recorded from a windowed iPadOS 26.5 app.
  it('reports only the hide when a window below the top of the screen dismisses', async () => {
    const { reports } = await observe('ios')
    native.window.height = 1033.5
    emit('keyboardWillShow', frame(838, 340))
    emit('keyboardWillChangeFrame', frame(1178, 340))
    emit('keyboardWillHide', frame(1178, 340))
    emitNativeInset(0)
    expect(reports).toEqual([195.5, 'hidden'])
  })

  it('corrects a wrong willShow frame once the keyboard settles outside the window', async () => {
    const { reports } = await observe('ios')
    emit('keyboardWillShow', frame(450, 174))
    emit('keyboardDidShow', frame(645))
    expect(reports).toEqual([174, 0])
  })

  // iPadOS moves both the top and bottom edge when one corner is dragged, and posts no keyboard event.
  it('takes the native overlap while a resize moves the window over the keyboard', async () => {
    const { keyboard, reports } = await observe('ios')
    native.state.shown = frame(740, 340)
    native.window.height = 834
    emit('keyboardWillShow', native.state.shown)
    emit('keyboardDidShow', native.state.shown)
    resizeWindow(1029, 191)
    expect(keyboard.currentSoftKeyboardHeight()).toBe(191)
    resizeWindow(486, 0)
    expect(keyboard.currentSoftKeyboardHeight()).toBe(0)
    emit('keyboardWillHide', frame(740, 340))
    resizeWindow(1087, 220)
    expect(reports).toEqual([94, 191, 0, 'hidden'])
  })

  it('lifts nothing while the window grows above a keyboard that stays outside it', async () => {
    const { keyboard, reports } = await observe('ios')
    native.state.shown = frame(602, 340)
    native.window.height = 558
    emit('keyboardDidShow', native.state.shown)
    resizeWindow(750, 0)
    expect(keyboard.currentSoftKeyboardHeight()).toBe(0)
    expect(reports).toEqual([])
  })

  it('ignores the empty didShow of an interrupted opening', async () => {
    const { reports } = await observe('ios')
    emit('keyboardWillShow', frame(289))
    emit('keyboardDidShow', frame(1366, 0))
    emit('keyboardWillHide', frame(1366))
    expect(reports).toEqual([335, 'hidden'])
  })

  // #75913: the page follows a dragged keyboard natively, so heights wait for the drag to end.
  it('holds heights during an interactive drag, then gives the last one, and a hide drops it', async () => {
    const { keyboard, reports } = await observe('ios')
    emit('keyboardWillShow', frame(289))
    keyboard.setInteractiveKeyboardDragActive(true)
    emit('keyboardWillChangeFrame', frame(500))
    emitNativeInset(124)
    emit('keyboardWillChangeFrame', frame(289))
    expect(reports).toEqual([335])
    keyboard.setInteractiveKeyboardDragActive(false)
    expect(reports).toEqual([335, 335])

    keyboard.setInteractiveKeyboardDragActive(true)
    emit('keyboardWillChangeFrame', frame(500))
    emitNativeInset(0)
    emit('keyboardWillHide', frame(624))
    keyboard.setInteractiveKeyboardDragActive(false)
    expect(reports).toEqual([335, 335, 'hidden'])
  })

  it('keeps the reported Android height', async () => {
    const { keyboard, reports } = await observe('android')
    native.state.shown = frame(645)
    emit('keyboardDidShow', frame(645))
    expect(reports).toEqual([335])
    expect(keyboard.currentSoftKeyboardHeight()).toBe(335)
  })
})
