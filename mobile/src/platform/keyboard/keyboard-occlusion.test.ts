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
  subscribeSoftKeyboard
} from './keyboard-occlusion'

function emitKeyboard(name: string, event: KeyboardEventPayload): void {
  for (const cb of listeners.get(name) ?? []) {
    cb(event)
  }
}

function emitReservedRegions(keyboardInset: number): void {
  for (const cb of reservedRegionListeners) {
    cb({ keyboardInset })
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

  it('keeps duration-0 partial drag frames and drag reserved-region updates off the settled occlusion and sendInit path', () => {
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
    const unsubscribe = subscribeSoftKeyboard(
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

      // Duration-0 partial drag overlap frames and reserved-region mirror updates must not resend init.
      emitKeyboard('keyboardWillChangeFrame', {
        endCoordinates: { screenY: 650, height: 336 },
        duration: 0
      })
      emitReservedRegions(194)
      emitKeyboard('keyboardWillChangeFrame', {
        endCoordinates: { screenY: 720, height: 336 },
        duration: 0
      })
      expect(shown).toEqual([336])
      expect(initCount).toBe(1)

      // Reversing back to the settled open height (non-zero duration) clears drag suppression without an extra init.
      emitKeyboard('keyboardWillChangeFrame', {
        endCoordinates: { screenY: 508, height: 336 },
        duration: 250
      })
      expect(shown).toEqual([336, 336])
      expect(initCount).toBe(1)

      // Settled non-zero-duration height change (e.g. emoji/accessory bar) updates occlusion and sends init once.
      emitKeyboard('keyboardWillChangeFrame', {
        endCoordinates: { screenY: 468, height: 376 },
        duration: 250
      })
      expect(shown).toEqual([336, 336, 376])
      expect(initCount).toBe(2)

      // Off-screen hide frame carries raw height=336 but zero window overlap and must be ignored.
      emitKeyboard('keyboardWillChangeFrame', {
        endCoordinates: { screenY: 844, height: 336 },
        duration: 250
      })
      expect(shown).toEqual([336, 336, 376])
      expect(initCount).toBe(2)

      // Explicit hide clears settled occlusion to 0 and sends init.
      emitKeyboard('keyboardWillHide', {
        endCoordinates: { screenY: 844, height: 336 },
        duration: 250
      })
      expect(hides).toBe(1)
      expect(route.keyboardInset()).toBe(0)
      expect(initCount).toBe(3)

      metrics = { screenY: 650, height: 336 }
      expect(currentSoftKeyboardHeight()).toBe(194)
    } finally {
      metrics = undefined
      unsubscribe()
    }
  })
})
