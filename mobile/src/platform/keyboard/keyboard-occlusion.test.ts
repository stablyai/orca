import { describe, expect, it, vi } from 'vitest'

type KeyboardEventPayload = {
  endCoordinates: { screenY: number; height: number }
  duration: number
}

const listeners = new Map<string, ((event: KeyboardEventPayload) => void)[]>()
let metrics: { screenY: number; height: number } | undefined

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  Dimensions: { get: () => ({ width: 390, height: 844 }) },
  Keyboard: {
    addListener: (name: string, cb: (event: KeyboardEventPayload) => void) => {
      const list = listeners.get(name) ?? []
      list.push(cb)
      listeners.set(name, list)
      return { remove: () => {} }
    },
    metrics: () => metrics
  }
}))

vi.mock('../../layout/reserved-regions', () => ({
  subscribeReservedRegionChanges: () => () => {}
}))

import {
  currentSoftKeyboardHeight,
  iosKeyboardWindowOverlap,
  subscribeSoftKeyboard
} from './keyboard-occlusion'

function emitKeyboard(name: string, event: KeyboardEventPayload): void {
  for (const cb of listeners.get(name) ?? []) {
    cb(event)
  }
}

describe('iosKeyboardWindowOverlap', () => {
  it('returns the full height for a docked keyboard at the bottom of the window', () => {
    expect(iosKeyboardWindowOverlap({ screenY: 508, height: 336 }, 844)).toBe(336)
  })

  it('returns true window overlap instead of raw frame height while dragged partway down', () => {
    expect(iosKeyboardWindowOverlap({ screenY: 650, height: 336 }, 844)).toBe(194)
  })

  it('returns 0 when the keyboard frame is below or above the window, or zero-height', () => {
    expect(iosKeyboardWindowOverlap({ screenY: 844, height: 336 }, 844)).toBe(0)
    expect(iosKeyboardWindowOverlap({ screenY: 900, height: 336 }, 844)).toBe(0)
    expect(iosKeyboardWindowOverlap({ screenY: -336, height: 336 }, 844)).toBe(0)
    expect(iosKeyboardWindowOverlap({ screenY: 508, height: 0 }, 844)).toBe(0)
    expect(iosKeyboardWindowOverlap({ screenY: 508, height: Number.NaN }, 844)).toBe(0)
  })

  it('clamps frames extending past the top edge and falls back to height when screenY is omitted', () => {
    expect(iosKeyboardWindowOverlap({ screenY: -100, height: 336 }, 844)).toBe(236)
    expect(iosKeyboardWindowOverlap({ height: 336 }, 844)).toBe(336)
  })

  it('reports true window overlap from iOS keyboard events and metrics during partial drag-down', () => {
    const shown: number[] = []
    const unsubscribe = subscribeSoftKeyboard(
      (height) => shown.push(height),
      () => {}
    )
    try {
      emitKeyboard('keyboardWillShow', {
        endCoordinates: { screenY: 508, height: 336 },
        duration: 250
      })
      emitKeyboard('keyboardWillChangeFrame', {
        endCoordinates: { screenY: 650, height: 336 },
        duration: 0
      })
      // Off-screen hide frame carries raw height=336 but zero window overlap and must be ignored.
      emitKeyboard('keyboardWillChangeFrame', {
        endCoordinates: { screenY: 844, height: 336 },
        duration: 250
      })
      expect(shown).toEqual([336, 194])

      metrics = { screenY: 650, height: 336 }
      expect(currentSoftKeyboardHeight()).toBe(194)
    } finally {
      metrics = undefined
      unsubscribe()
    }
  })
})
