import { describe, expect, it, vi } from 'vitest'

type KeyboardEventPayload = {
  endCoordinates: { screenY: number; height: number }
  duration: number
}

const listeners = new Map<string, ((event: KeyboardEventPayload) => void)[]>()
const reservedRegionListeners = new Set<(regions: { keyboardInset?: number }) => void>()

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
    metrics: () => undefined
  }
}))

vi.mock('../../layout/reserved-regions', () => ({
  subscribeReservedRegionChanges: (cb: (regions: { keyboardInset?: number }) => void) => {
    reservedRegionListeners.add(cb)
    return () => {
      reservedRegionListeners.delete(cb)
    }
  }
}))

import { setInteractiveKeyboardDragActive, subscribeSoftKeyboard } from './keyboard-occlusion'

const emitKeyboard = (name: string, event: KeyboardEventPayload) =>
  listeners.get(name)?.forEach((cb) => cb(event))
const emitReserved = (keyboardInset: number) =>
  reservedRegionListeners.forEach((cb) => cb({ keyboardInset }))

describe('interactive keyboard drag', () => {
  it('holds height reports during a drag, then gives the last one, and a hide drops it', () => {
    const shown: number[] = []
    let hides = 0
    const off = subscribeSoftKeyboard(
      (height) => shown.push(height),
      () => (hides += 1)
    )
    const changeFrame = (screenY: number, height: number) =>
      emitKeyboard('keyboardWillChangeFrame', { endCoordinates: { screenY, height }, duration: 0 })
    try {
      emitKeyboard('keyboardWillShow', {
        endCoordinates: { screenY: 508, height: 336 },
        duration: 250
      })
      // A zero-duration change outside a drag (emoji keyboard, toolbar) is a settled height.
      changeFrame(468, 376)
      expect(shown).toEqual([336, 376])

      setInteractiveKeyboardDragActive(true)
      emitReserved(300)
      changeFrame(650, 376)
      changeFrame(468, 376)
      expect(shown).toEqual([336, 376])
      setInteractiveKeyboardDragActive(false)
      expect(shown).toEqual([336, 376, 376])

      setInteractiveKeyboardDragActive(true)
      changeFrame(650, 376)
      emitKeyboard('keyboardWillHide', {
        endCoordinates: { screenY: 844, height: 376 },
        duration: 250
      })
      expect(hides).toBe(1)
      setInteractiveKeyboardDragActive(false)
      expect(shown).toEqual([336, 376, 376])
    } finally {
      setInteractiveKeyboardDragActive(false)
      off()
    }
  })
})
