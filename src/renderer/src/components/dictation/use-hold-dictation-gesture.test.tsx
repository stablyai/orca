// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import {
  dictationShortcutModeSettings,
  type DictationShortcutMode
} from '../../../../shared/speech/dictation/dictation-shortcut-mode'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { KeybindingOverrides } from '../../../../shared/keybindings/types'
import { useHoldDictationGesture } from './use-hold-dictation-gesture'

let shortcutPlatform: NodeJS.Platform = 'darwin'

vi.mock('@/lib/keyboard/shortcut-platform', () => ({
  getShortcutPlatform: () => shortcutPlatform
}))

const DEFAULT_KEYBINDINGS: KeybindingOverrides = {
  'voice.dictation': ['Mod+E', 'DoubleTap+Mod']
}

type HarnessOptions = {
  mode: DictationShortcutMode
  keybindings?: KeybindingOverrides
  terminalShortcutPolicy?: GlobalSettings['terminalShortcutPolicy']
  pendingOnFirstStart?: boolean
}

type Harness = {
  isHolding: () => boolean
  startDictation: ReturnType<typeof vi.fn<() => void>>
  stopDictation: ReturnType<typeof vi.fn<() => void>>
  cancelPendingStart: ReturnType<typeof vi.fn<() => boolean>>
  unmount: () => void
}

function mountGesture(options: HarnessOptions): Harness {
  let underway = false
  let pending = false
  let firstStartPending = options.pendingOnFirstStart === true
  let readHolding = (): boolean => false
  const startDictation = vi.fn<() => void>(() => {
    if (firstStartPending) {
      firstStartPending = false
      pending = true
      return
    }
    underway = true
  })
  const stopDictation = vi.fn<() => void>(() => {
    pending = false
    underway = false
  })
  const cancelPendingStart = vi.fn<() => boolean>(() => {
    if (!pending) {
      return false
    }
    pending = false
    return true
  })
  const baseSettings = getDefaultSettings('/fixture')
  const voice: GlobalSettings['voice'] = {
    ...baseSettings.voice,
    enabled: true,
    ...dictationShortcutModeSettings(options.mode)
  }

  function Host(): null {
    const { isHolding } = useHoldDictationGesture({
      canStartDictation: () => !underway,
      isDictationUnderway: () => underway,
      cancelPendingStart,
      keybindings: options.keybindings ?? DEFAULT_KEYBINDINGS,
      voice,
      terminalShortcutPolicy: options.terminalShortcutPolicy,
      startDictation,
      stopDictation
    })
    readHolding = isHolding
    return null
  }

  const { unmount } = render(<Host />)
  return {
    isHolding: () => readHolding(),
    startDictation,
    stopDictation,
    cancelPendingStart,
    unmount
  }
}

function dispatchKey(
  type: 'keydown' | 'keyup',
  init: KeyboardEventInit,
  target: EventTarget = window
): KeyboardEvent {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

type ModifierFixture = { key: string; code: string; flag: 'metaKey' | 'ctrlKey' }

function doubleTapModifier(modifier: ModifierFixture, target: EventTarget = window): KeyboardEvent {
  dispatchKey('keydown', { key: modifier.key, code: modifier.code, [modifier.flag]: true }, target)
  vi.advanceTimersByTime(40)
  dispatchKey('keyup', { key: modifier.key, code: modifier.code, [modifier.flag]: false }, target)
  vi.advanceTimersByTime(60)
  return dispatchKey(
    'keydown',
    { key: modifier.key, code: modifier.code, [modifier.flag]: true },
    target
  )
}

const MAC_CMD: ModifierFixture = { key: 'Meta', code: 'MetaLeft', flag: 'metaKey' }
const LINUX_CTRL: ModifierFixture = { key: 'Control', code: 'ControlLeft', flag: 'ctrlKey' }

describe('useHoldDictationGesture', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    shortcutPlatform = 'darwin'
  })

  afterEach(() => {
    cleanup()
    document.body.replaceChildren()
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    vi.useRealTimers()
  })

  it('starts and stops dictation on DoubleTap+Mod hold and quick release in Hold mode on macOS', () => {
    const { isHolding, startDictation, stopDictation } = mountGesture({ mode: 'hold' })

    const secondPress = doubleTapModifier(MAC_CMD)
    expect(secondPress.defaultPrevented).toBe(true)
    expect(startDictation).toHaveBeenCalledTimes(1)
    expect(isHolding()).toBe(true)

    vi.advanceTimersByTime(500)
    expect(stopDictation).toHaveBeenCalledTimes(0)
    expect(isHolding()).toBe(true)

    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    expect(stopDictation).toHaveBeenCalledTimes(1)
    expect(isHolding()).toBe(false)

    // Quick release also stops in Hold mode.
    vi.advanceTimersByTime(400)
    doubleTapModifier(MAC_CMD)
    expect(startDictation).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(80)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    expect(stopDictation).toHaveBeenCalledTimes(2)
    expect(isHolding()).toBe(false)
  })

  it('stops dictation on release after holding DoubleTap+Mod >= 300ms in Auto mode on macOS without repeat events', () => {
    const { isHolding, startDictation, stopDictation } = mountGesture({ mode: 'auto' })

    doubleTapModifier(MAC_CMD)
    expect(startDictation).toHaveBeenCalledTimes(1)
    expect(isHolding()).toBe(true)

    vi.advanceTimersByTime(500)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    expect(stopDictation).toHaveBeenCalledTimes(1)
    expect(isHolding()).toBe(false)
  })

  it('keeps dictation running on quick DoubleTap+Mod release in Auto mode and stops on the next double-tap', () => {
    const { isHolding, startDictation, stopDictation } = mountGesture({ mode: 'auto' })

    doubleTapModifier(MAC_CMD)
    expect(startDictation).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(80)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    expect(stopDictation).toHaveBeenCalledTimes(0)
    expect(isHolding()).toBe(false)

    vi.advanceTimersByTime(400)
    doubleTapModifier(MAC_CMD)
    expect(stopDictation).toHaveBeenCalledTimes(1)
    expect(startDictation).toHaveBeenCalledTimes(1)
  })

  it('triggers DoubleTap+Mod hold-to-talk from a terminal target under terminal-first policy', () => {
    const terminal = document.body.appendChild(document.createElement('textarea'))
    terminal.className = 'xterm-helper-textarea'
    const { startDictation, stopDictation } = mountGesture({
      mode: 'hold',
      terminalShortcutPolicy: 'terminal-first'
    })

    const secondPress = doubleTapModifier(MAC_CMD, terminal)
    expect(secondPress.defaultPrevented).toBe(true)
    expect(startDictation).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(400)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false }, terminal)
    expect(stopDictation).toHaveBeenCalledTimes(1)
  })

  it('resets armed double-tap on blur and ignores shortcut-recorder events', () => {
    const { startDictation } = mountGesture({ mode: 'hold' })

    // Blur between tap 1 and tap 2 prevents a phantom double-tap.
    dispatchKey('keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true })
    vi.advanceTimersByTime(40)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    window.dispatchEvent(new Event('blur'))
    vi.advanceTimersByTime(40)
    dispatchKey('keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true })
    expect(startDictation).toHaveBeenCalledTimes(0)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })

    // Events inside the shortcut recorder never start dictation and reset any armed tap.
    const recorder = document.body.appendChild(document.createElement('button'))
    recorder.setAttribute('data-shortcut-recorder-active', 'true')
    doubleTapModifier(MAC_CMD, recorder)
    expect(startDictation).toHaveBeenCalledTimes(0)

    vi.advanceTimersByTime(400)
    dispatchKey('keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true })
    vi.advanceTimersByTime(40)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    dispatchKey('keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true }, recorder)
    vi.advanceTimersByTime(40)
    dispatchKey('keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true })
    expect(startDictation).toHaveBeenCalledTimes(0)
  })

  it('handles Linux auto-repeat on held DoubleTap+Ctrl and stops on blur after >= 300ms in Auto mode', () => {
    shortcutPlatform = 'linux'
    const { isHolding, startDictation, stopDictation } = mountGesture({
      mode: 'auto',
      keybindings: { 'voice.dictation': ['Mod+E', 'DoubleTap+Ctrl'] }
    })

    doubleTapModifier(LINUX_CTRL)
    expect(startDictation).toHaveBeenCalledTimes(1)
    expect(isHolding()).toBe(true)

    vi.advanceTimersByTime(350)
    const repeatEvent = dispatchKey('keydown', {
      key: 'Control',
      code: 'ControlLeft',
      ctrlKey: true,
      repeat: true
    })
    expect(repeatEvent.defaultPrevented).toBe(true)
    expect(startDictation).toHaveBeenCalledTimes(1)
    expect(stopDictation).toHaveBeenCalledTimes(0)

    window.dispatchEvent(new Event('blur'))
    expect(stopDictation).toHaveBeenCalledTimes(1)
    expect(isHolding()).toBe(false)
  })

  it('preserves macOS Mod+E chord behavior in Auto and Hold modes', () => {
    // Auto mode: tapping Cmd+E and holding Cmd alone (no e repeat) stays hands-free on Cmd keyup.
    const auto = mountGesture({ mode: 'auto' })
    dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true })
    expect(auto.startDictation).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(500)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    expect(auto.stopDictation).toHaveBeenCalledTimes(0)

    cleanup()

    // Hold mode: holding Mod+E starts and releasing stops cleanly.
    const hold = mountGesture({ mode: 'hold' })
    dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true })
    expect(hold.startDictation).toHaveBeenCalledTimes(1)
    expect(hold.isHolding()).toBe(true)
    vi.advanceTimersByTime(400)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    expect(hold.stopDictation).toHaveBeenCalledTimes(1)
    expect(hold.isHolding()).toBe(false)
  })

  it('uses elapsed time when cancelling a long Auto DoubleTap+Mod hold on blur, hidden visibility, and unmount', () => {
    const held = mountGesture({ mode: 'auto' })

    // Blur after >= 300ms hold without repeat events stops dictation.
    doubleTapModifier(MAC_CMD)
    expect(held.startDictation).toHaveBeenCalledTimes(1)
    expect(held.isHolding()).toBe(true)
    vi.advanceTimersByTime(500)
    window.dispatchEvent(new Event('blur'))
    expect(held.stopDictation).toHaveBeenCalledTimes(1)
    expect(held.isHolding()).toBe(false)

    // Hidden visibility after >= 300ms hold without repeat events stops dictation.
    vi.advanceTimersByTime(400)
    doubleTapModifier(MAC_CMD)
    expect(held.startDictation).toHaveBeenCalledTimes(2)
    expect(held.isHolding()).toBe(true)
    vi.advanceTimersByTime(500)
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(held.stopDictation).toHaveBeenCalledTimes(2)
    expect(held.isHolding()).toBe(false)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })

    // Unmount/cleanup after >= 300ms hold without repeat events stops dictation.
    vi.advanceTimersByTime(400)
    doubleTapModifier(MAC_CMD)
    expect(held.startDictation).toHaveBeenCalledTimes(3)
    expect(held.isHolding()).toBe(true)
    vi.advanceTimersByTime(500)
    held.unmount()
    expect(held.stopDictation).toHaveBeenCalledTimes(3)
    expect(held.isHolding()).toBe(false)

    // Quick Auto double-tap (< 300ms) + blur stays hands-free.
    const quickTap = mountGesture({ mode: 'auto' })
    doubleTapModifier(MAC_CMD)
    expect(quickTap.startDictation).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(80)
    window.dispatchEvent(new Event('blur'))
    expect(quickTap.stopDictation).toHaveBeenCalledTimes(0)
    expect(quickTap.isHolding()).toBe(false)
    quickTap.unmount()

    // macOS Mod+E chord + 500ms + blur preserves existing chord fallback.
    const chord = mountGesture({ mode: 'auto' })
    dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true })
    expect(chord.startDictation).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(500)
    window.dispatchEvent(new Event('blur'))
    expect(chord.stopDictation).toHaveBeenCalledTimes(0)
    expect(chord.isHolding()).toBe(false)
  })

  it('releases active Hold double-tap and chord when keyup targets a shortcut recorder and resets detector', () => {
    const recorder = document.body.appendChild(document.createElement('button'))
    recorder.setAttribute('data-shortcut-recorder-active', 'true')
    const { isHolding, startDictation, stopDictation } = mountGesture({ mode: 'hold' })

    // Active Hold DoubleTap+Mod released on shortcut recorder stops and clears hold.
    doubleTapModifier(MAC_CMD)
    expect(startDictation).toHaveBeenCalledTimes(1)
    expect(isHolding()).toBe(true)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false }, recorder)
    expect(stopDictation).toHaveBeenCalledTimes(1)
    expect(isHolding()).toBe(false)

    // Active Hold Mod+E chord released on shortcut recorder stops and clears hold.
    vi.advanceTimersByTime(400)
    dispatchKey('keydown', { key: 'e', code: 'KeyE', metaKey: true })
    expect(startDictation).toHaveBeenCalledTimes(2)
    expect(isHolding()).toBe(true)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false }, recorder)
    expect(stopDictation).toHaveBeenCalledTimes(2)
    expect(isHolding()).toBe(false)

    // Keyup targeting the recorder still resets any armed first tap in the double-tap detector.
    vi.advanceTimersByTime(400)
    dispatchKey('keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true })
    vi.advanceTimersByTime(40)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    vi.advanceTimersByTime(40)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false }, recorder)
    vi.advanceTimersByTime(40)
    dispatchKey('keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true })
    expect(startDictation).toHaveBeenCalledTimes(2)
  })

  it('cancels an in-flight pending start on a second Auto DoubleTap+Mod and starts cleanly on the third', () => {
    const { isHolding, startDictation, stopDictation, cancelPendingStart } = mountGesture({
      mode: 'auto',
      pendingOnFirstStart: true
    })

    // First quick double-tap starts and leaves pending model check active (underway remains false).
    doubleTapModifier(MAC_CMD)
    expect(startDictation).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(80)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    expect(stopDictation).toHaveBeenCalledTimes(0)
    expect(isHolding()).toBe(false)

    // Second quick double-tap cancels pending start without restarting or arming a hold.
    vi.advanceTimersByTime(400)
    doubleTapModifier(MAC_CMD)
    expect(cancelPendingStart).toHaveBeenCalledTimes(2)
    expect(cancelPendingStart).toHaveNthReturnedWith(2, true)
    expect(startDictation).toHaveBeenCalledTimes(1)
    expect(stopDictation).toHaveBeenCalledTimes(0)
    expect(isHolding()).toBe(false)
    vi.advanceTimersByTime(80)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    expect(stopDictation).toHaveBeenCalledTimes(0)
    expect(isHolding()).toBe(false)

    // Third double-tap starts cleanly once pending is cleared.
    vi.advanceTimersByTime(400)
    doubleTapModifier(MAC_CMD)
    expect(startDictation).toHaveBeenCalledTimes(2)
    expect(isHolding()).toBe(true)
    vi.advanceTimersByTime(400)
    dispatchKey('keyup', { key: 'Meta', code: 'MetaLeft', metaKey: false })
    expect(stopDictation).toHaveBeenCalledTimes(1)
    expect(isHolding()).toBe(false)
  })
})
