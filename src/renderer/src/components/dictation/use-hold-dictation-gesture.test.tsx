// @vitest-environment happy-dom
import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installAppKeyboardRouter } from '@/lib/keyboard/app-keyboard-router'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type {
  KeybindingOverrides,
  PhysicalModifierToken
} from '../../../../shared/keybindings/types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { dispatchDictationHoldStart } from './dictation-control-events'
import { useHoldDictationGesture } from './use-hold-dictation-gesture'

type VoiceArg = GlobalSettings['voice']

let holdStartListener: ((data: { modifier: PhysicalModifierToken }) => void) | null = null
const originalPlatform = Object.getOwnPropertyDescriptor(Navigator.prototype, 'platform')
const originalUserAgent = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgent')
const originalWindowApi: unknown = Reflect.get(window, 'api')

function stubPlatform(platform: 'darwin' | 'win32'): void {
  Object.defineProperty(Navigator.prototype, 'platform', {
    configurable: true,
    get: () => (platform === 'darwin' ? 'MacIntel' : 'Win32')
  })
  Object.defineProperty(Navigator.prototype, 'userAgent', {
    configurable: true,
    get: () =>
      platform === 'darwin'
        ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
  })
}

function Harness(props: {
  voice: VoiceArg
  keybindings: KeybindingOverrides
  startDictation: () => void
  stopDictation: () => void
  isUnderway: () => boolean
  canStart?: () => boolean
}) {
  useHoldDictationGesture({
    canStartDictation: props.canStart ?? (() => !props.isUnderway()),
    isDictationUnderway: props.isUnderway,
    keybindings: props.keybindings,
    voice: props.voice,
    terminalShortcutPolicy: 'orca-first',
    startDictation: props.startDictation,
    stopDictation: props.stopDictation
  })
  return null
}

function voiceConfig(mode: 'hold' | 'auto'): VoiceArg {
  const baseVoice = getDefaultSettings('/fixture').voice
  if (!baseVoice) {
    throw new Error('Expected default voice settings')
  }
  return {
    ...baseVoice,
    enabled: true,
    dictationMode: mode === 'hold' ? 'hold' : 'toggle',
    dictationHoldToRecord: mode === 'auto'
  }
}

describe('useHoldDictationGesture double-tap hold', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000)
    installAppKeyboardRouter()
    stubPlatform('darwin')
    holdStartListener = null
    Reflect.set(window, 'api', {
      ui: {
        onDictationHoldStart: vi.fn(
          (callback: (data: { modifier: PhysicalModifierToken }) => void) => {
            holdStartListener = callback
            return () => {
              if (holdStartListener === callback) {
                holdStartListener = null
              }
            }
          }
        )
      }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    holdStartListener = null
    if (originalPlatform) {
      Object.defineProperty(Navigator.prototype, 'platform', originalPlatform)
    }
    if (originalUserAgent) {
      Object.defineProperty(Navigator.prototype, 'userAgent', originalUserAgent)
    }
    Reflect.set(window, 'api', originalWindowApi)
    document.body.replaceChildren()
  })

  it('starts on IPC hold-start and stops on modifier keyup in Hold mode', () => {
    let recording = false
    const startDictation = vi.fn(() => {
      recording = true
    })
    const stopDictation = vi.fn(() => {
      recording = false
    })

    const view = render(
      <Harness
        voice={voiceConfig('hold')}
        keybindings={{ 'voice.dictation': ['Mod+E', 'DoubleTap+Mod'] }}
        startDictation={startDictation}
        stopDictation={stopDictation}
        isUnderway={() => recording}
      />
    )

    act(() => {
      holdStartListener?.({ modifier: 'Cmd' })
    })
    expect(startDictation).toHaveBeenCalledTimes(1)
    expect(stopDictation).not.toHaveBeenCalled()

    // Releasing an unrelated modifier does not end the Cmd hold.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', code: 'ShiftLeft' }))
    })
    expect(stopDictation).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(100)
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta', code: 'MetaLeft' }))
    })
    expect(stopDictation).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('keeps a short double-tap running in Auto mode and stops a held double-tap on Cmd release on macOS', () => {
    let recording = false
    const startDictation = vi.fn(() => {
      recording = true
    })
    const stopDictation = vi.fn(() => {
      recording = false
    })

    const view = render(
      <Harness
        voice={voiceConfig('auto')}
        keybindings={{ 'voice.dictation': ['Mod+E', 'DoubleTap+Mod'] }}
        startDictation={startDictation}
        stopDictation={stopDictation}
        isUnderway={() => recording}
      />
    )

    // Short tap (< 300 ms) starts dictation and leaves it running on release.
    act(() => {
      holdStartListener?.({ modifier: 'Cmd' })
      vi.advanceTimersByTime(100)
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta', code: 'MetaLeft' }))
    })
    expect(startDictation).toHaveBeenCalledTimes(1)
    expect(stopDictation).not.toHaveBeenCalled()

    // Second double-tap while recording stops it immediately.
    act(() => {
      holdStartListener?.({ modifier: 'Cmd' })
    })
    expect(stopDictation).toHaveBeenCalledTimes(1)

    // Held double-tap (>= 300 ms) stops when Cmd is released on macOS.
    act(() => {
      holdStartListener?.({ modifier: 'Cmd' })
      vi.advanceTimersByTime(500)
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta', code: 'MetaLeft' }))
    })
    expect(startDictation).toHaveBeenCalledTimes(2)
    expect(stopDictation).toHaveBeenCalledTimes(2)
    view.unmount()
  })

  it('ignores bare DOM modifier double taps without an authoritative hold-start signal', () => {
    let recording = false
    const startDictation = vi.fn(() => {
      recording = true
    })
    const stopDictation = vi.fn(() => {
      recording = false
    })

    const view = render(
      <Harness
        voice={voiceConfig('auto')}
        keybindings={{ 'voice.dictation': ['Mod+E', 'DoubleTap+Mod'] }}
        startDictation={startDictation}
        stopDictation={stopDictation}
        isUnderway={() => recording}
      />
    )

    // Simulates Cmd+1 (swallowed by main) followed by Cmd within 300 ms.
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true })
      )
      vi.advanceTimersByTime(30)
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta', code: 'MetaLeft' }))
      vi.advanceTimersByTime(80)
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Meta', code: 'MetaLeft', metaKey: true })
      )
      vi.advanceTimersByTime(50)
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Meta', code: 'MetaLeft' }))
    })
    expect(startDictation).not.toHaveBeenCalled()
    expect(stopDictation).not.toHaveBeenCalled()
    view.unmount()
  })

  it('supports secondary-window hold-start events and sandboxed-iframe fallback', () => {
    let recording = false
    const startDictation = vi.fn(() => {
      recording = true
    })
    const stopDictation = vi.fn(() => {
      recording = false
    })

    const view = render(
      <Harness
        voice={voiceConfig('hold')}
        keybindings={{ 'voice.dictation': ['DoubleTap+Shift'] }}
        startDictation={startDictation}
        stopDictation={stopDictation}
        isUnderway={() => recording}
      />
    )

    act(() => {
      dispatchDictationHoldStart('Shift')
      vi.advanceTimersByTime(100)
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', code: 'ShiftLeft' }))
    })
    expect(startDictation).toHaveBeenCalledTimes(1)
    expect(stopDictation).toHaveBeenCalledTimes(1)

    // Inside a sandboxed iframe, outer keyup cannot arrive: Hold stays idle, Auto toggles cleanly.
    const iframe = document.createElement('iframe')
    iframe.setAttribute('sandbox', 'allow-scripts')
    const activeSpy = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(iframe)
    try {
      act(() => {
        holdStartListener?.({ modifier: 'Shift' })
      })
      expect(startDictation).toHaveBeenCalledTimes(1)

      view.rerender(
        <Harness
          voice={voiceConfig('auto')}
          keybindings={{ 'voice.dictation': ['DoubleTap+Shift'] }}
          startDictation={startDictation}
          stopDictation={stopDictation}
          isUnderway={() => recording}
        />
      )
      act(() => {
        holdStartListener?.({ modifier: 'Shift' })
      })
      expect(startDictation).toHaveBeenCalledTimes(2)
      act(() => {
        holdStartListener?.({ modifier: 'Shift' })
      })
      expect(stopDictation).toHaveBeenCalledTimes(2)
    } finally {
      activeSpy.mockRestore()
    }
    view.unmount()
  })

  it('times modifier-only blur by elapsed duration in Auto mode without key repeat', () => {
    let recording = false
    const startDictation = vi.fn(() => {
      recording = true
    })
    const stopDictation = vi.fn(() => {
      recording = false
    })

    const view = render(
      <Harness
        voice={voiceConfig('auto')}
        keybindings={{ 'voice.dictation': ['Mod+E', 'DoubleTap+Mod'] }}
        startDictation={startDictation}
        stopDictation={stopDictation}
        isUnderway={() => recording}
      />
    )

    // Holding >= 300 ms without modifier repeat and blurring (e.g. Cmd+Tab away) stops dictation.
    act(() => {
      holdStartListener?.({ modifier: 'Cmd' })
      vi.advanceTimersByTime(500)
      window.dispatchEvent(new Event('blur'))
    })
    expect(startDictation).toHaveBeenCalledTimes(1)
    expect(stopDictation).toHaveBeenCalledTimes(1)

    // Blurring within < 300 ms keeps tap-mode dictation running.
    act(() => {
      holdStartListener?.({ modifier: 'Cmd' })
      vi.advanceTimersByTime(100)
      window.dispatchEvent(new Event('blur'))
    })
    expect(startDictation).toHaveBeenCalledTimes(2)
    expect(stopDictation).toHaveBeenCalledTimes(1)
    view.unmount()
  })
})
