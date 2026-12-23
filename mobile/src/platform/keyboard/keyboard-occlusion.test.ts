import { describe, expect, it, vi } from 'vitest'

type KeyboardEventPayload = {
  endCoordinates: { screenY: number; height: number }
  duration: number
}

const listeners = new Map<string, ((event: KeyboardEventPayload) => void)[]>()
const reservedRegionListeners = new Set<(regions: { keyboardInset?: number }) => void>()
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
  subscribeReservedRegionChanges: (cb: (regions: { keyboardInset?: number }) => void) => {
    reservedRegionListeners.add(cb)
    return () => {
      reservedRegionListeners.delete(cb)
    }
  }
}))

import { createBridgeHostRoute } from '../../mobile-web-shell/host-bridge/bridge-host-route'
import {
  currentSoftKeyboardHeight,
  iosKeyboardWindowOverlap,
  setInteractiveKeyboardDragActive,
  subscribeSoftKeyboard
} from './keyboard-occlusion'

const emitKeyboard = (name: string, event: KeyboardEventPayload) =>
  listeners.get(name)?.forEach((cb) => cb(event))
const emitReserved = (keyboardInset: number) =>
  reservedRegionListeners.forEach((cb) => cb({ keyboardInset }))

describe('iosKeyboardWindowOverlap and interactive drag suppression', () => {
  it('computes true iOS window overlap for docked, partial, off-screen, clamped, and omitted screenY frames', () => {
    expect(iosKeyboardWindowOverlap({ screenY: 508, height: 336 }, 844)).toBe(336)
    expect(iosKeyboardWindowOverlap({ screenY: 650, height: 336 }, 844)).toBe(194)
    expect(iosKeyboardWindowOverlap({ screenY: 844, height: 336 }, 844)).toBe(0)
    expect(iosKeyboardWindowOverlap({ screenY: 900, height: 336 }, 844)).toBe(0)
    expect(iosKeyboardWindowOverlap({ screenY: -336, height: 336 }, 844)).toBe(0)
    expect(iosKeyboardWindowOverlap({ screenY: 508, height: 0 }, 844)).toBe(0)
    expect(iosKeyboardWindowOverlap({ screenY: 508, height: Number.NaN }, 844)).toBe(0)
    expect(iosKeyboardWindowOverlap({ screenY: -100, height: 336 }, 844)).toBe(236)
    expect(iosKeyboardWindowOverlap({ height: 336 }, 844)).toBe(336)
    // An iPad window shorter than its screen sits at an unknown offset, so 100 pt too little must not be reported.
    expect(iosKeyboardWindowOverlap({ screenY: 700, height: 324 }, 800, 1024)).toBe(324)
  })

  it('delivers zero-duration settled height changes and buffers reserved-first partial drags until drag exit', () => {
    const shown: number[] = []
    let hides = 0
    let initCount = 0
    const route = createBridgeHostRoute({
      opened: { pathname: '/hosts/h1/chat' },
      refused: false,
      sendInit: () => {
        initCount += 1
      },
      onRefused: () => {}
    })
    const off = subscribeSoftKeyboard(
      (height) => {
        shown.push(height)
        route.publishKeyboardInset(height, true)
      },
      () => {
        hides += 1
        route.publishKeyboardInset(0, true)
      }
    )
    try {
      emitKeyboard('keyboardWillShow', {
        endCoordinates: { screenY: 508, height: 336 },
        duration: 250
      })
      expect(shown).toEqual([336])
      expect(initCount).toBe(1)

      // (a) Settled zero-duration height change outside drag (e.g. emoji/toolbar) must NOT be suppressed.
      emitKeyboard('keyboardWillChangeFrame', {
        endCoordinates: { screenY: 468, height: 376 },
        duration: 0
      })
      emitReserved(376)
      expect(shown).toEqual([336, 376, 376])
      expect(initCount).toBe(2)

      // Return to 336 before interactive drag.
      emitKeyboard('keyboardWillChangeFrame', {
        endCoordinates: { screenY: 508, height: 336 },
        duration: 0
      })
      expect(initCount).toBe(3)

      // (b) Reserved-first partial drag + reversal at N=30 and 10N=300: 0 intermediate emissions during drag.
      for (const n of [30, 300]) {
        const shownBefore = shown.length
        const initBefore = initCount
        setInteractiveKeyboardDragActive(true)
        for (let i = 1; i <= n; i += 1) {
          const inset = Math.max(1, 336 - (i % 150))
          emitReserved(inset)
          emitKeyboard('keyboardWillChangeFrame', {
            endCoordinates: { screenY: 844 - inset, height: 336 },
            duration: 0
          })
        }
        // Reversal back to 336 while still in drag/settle.
        emitKeyboard('keyboardWillChangeFrame', {
          endCoordinates: { screenY: 508, height: 336 },
          duration: 0
        })
        emitReserved(336)
        expect(shown.length - shownBefore).toBe(0)
        expect(initCount - initBefore).toBe(0)

        // Exiting drag immediately reconciles 336 with zero extra init frames.
        setInteractiveKeyboardDragActive(false)
        expect(shown.at(-1)).toBe(336)
        expect(initCount - initBefore).toBe(0)
      }

      // Definitive willHide during active drag emits 0 immediately without waiting for drag exit, and clears stale partial buffer.
      const shownBeforeHide = shown.length
      setInteractiveKeyboardDragActive(true)
      emitReserved(194)
      emitKeyboard('keyboardWillChangeFrame', {
        endCoordinates: { screenY: 650, height: 336 },
        duration: 0
      })
      emitKeyboard('keyboardWillHide', {
        endCoordinates: { screenY: 844, height: 336 },
        duration: 250
      })
      expect(hides).toBe(1)
      expect(route.keyboardInset()).toBe(0)
      expect(initCount).toBe(4)
      setInteractiveKeyboardDragActive(false)
      expect(hides).toBe(1)
      expect(shown.length).toBe(shownBeforeHide)
      expect(route.keyboardInset()).toBe(0)
      expect(initCount).toBe(4)

      metrics = { screenY: 650, height: 336 }
      expect(currentSoftKeyboardHeight()).toBe(194)
    } finally {
      setInteractiveKeyboardDragActive(false)
      metrics = undefined
      off()
    }
  })
})
