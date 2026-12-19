// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultVoiceSettings } from '../../../../shared/orca-profiles/constants'
import type { VoiceSettings } from '../../../../shared/speech/speech-types'
import { useHoldDictationGesture } from './use-hold-dictation-gesture'

afterEach(cleanup)

describe('useHoldDictationGesture bare function keys', () => {
  it('starts once on bare F20 keydown (ignoring repeats) and stops on F20 keyup', () => {
    const startDictation = vi.fn<() => void>()
    const stopDictation = vi.fn<() => void>()
    const voice: VoiceSettings = {
      ...getDefaultVoiceSettings(),
      enabled: true,
      dictationMode: 'hold'
    }

    renderHook(() =>
      useHoldDictationGesture({
        canStartDictation: () => true,
        isDictationUnderway: () => false,
        keybindings: { 'voice.dictation': ['F20'] },
        voice,
        terminalShortcutPolicy: 'orca-first',
        startDictation,
        stopDictation
      })
    )

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F20', code: 'F20', bubbles: true }))
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F20', code: 'F20', repeat: true, bubbles: true })
      )
    })
    expect(startDictation).toHaveBeenCalledTimes(1)
    expect(stopDictation).toHaveBeenCalledTimes(0)

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'F20', code: 'F20', bubbles: true }))
    })
    expect(stopDictation).toHaveBeenCalledTimes(1)

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Unidentified', code: 'F20', bubbles: true })
      )
    })
    expect(startDictation).toHaveBeenCalledTimes(2)

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'Unidentified', code: 'F20', bubbles: true })
      )
    })
    expect(stopDictation).toHaveBeenCalledTimes(2)
  })

  it('starts on Shift+F20 keydown and stops on releasing F20 or Shift', () => {
    const startDictation = vi.fn<() => void>()
    const stopDictation = vi.fn<() => void>()
    const voice: VoiceSettings = {
      ...getDefaultVoiceSettings(),
      enabled: true,
      dictationMode: 'hold'
    }

    renderHook(() =>
      useHoldDictationGesture({
        canStartDictation: () => true,
        isDictationUnderway: () => false,
        keybindings: { 'voice.dictation': ['Shift+F20'] },
        voice,
        terminalShortcutPolicy: 'orca-first',
        startDictation,
        stopDictation
      })
    )

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F20', code: 'F20', shiftKey: true, bubbles: true })
      )
    })
    expect(startDictation).toHaveBeenCalledTimes(1)

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'F20', code: 'F20', shiftKey: true, bubbles: true })
      )
    })
    expect(stopDictation).toHaveBeenCalledTimes(1)

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'F20', code: 'F20', shiftKey: true, bubbles: true })
      )
    })
    expect(startDictation).toHaveBeenCalledTimes(2)

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'Shift', code: 'ShiftLeft', bubbles: true })
      )
    })
    expect(stopDictation).toHaveBeenCalledTimes(2)
  })
})
