// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'

const keyboardListeners = new Map<string, Set<(event: unknown) => void>>()
const appStateListeners = new Set<(state: string) => void>()

vi.mock('react-native', () => ({
  AppState: {
    addEventListener: (_event: string, listener: (state: string) => void) => {
      appStateListeners.add(listener)
      return { remove: () => appStateListeners.delete(listener) }
    }
  },
  Dimensions: { get: () => ({ width: 400, height: 800 }) },
  Keyboard: {
    addListener: (event: string, listener: (event: unknown) => void) => {
      const set = keyboardListeners.get(event) ?? new Set()
      set.add(listener)
      keyboardListeners.set(event, set)
      return { remove: () => set.delete(listener) }
    },
    metrics: () => null
  }
}))
vi.mock('../host-os', () => ({ hostOs: () => 'ios' }))
vi.mock('../../layout/reserved-regions', () => ({
  subscribeKeyboardInset: () => () => {}
}))

import { useSoftKeyboard, type SoftKeyboardState } from './keyboard-occlusion'

describe('soft keyboard occlusion', () => {
  it('clears a shown keyboard when the app backgrounds without a hide event', async () => {
    let current: SoftKeyboardState = { height: 0, visible: false }
    function Harness() {
      current = useSoftKeyboard()
      return null
    }
    let renderer!: ReturnType<typeof create>
    await act(async () => {
      renderer = create(createElement(Harness))
    })
    expect(current).toEqual({ height: 0, visible: false })

    await act(async () => {
      for (const listener of keyboardListeners.get('keyboardWillShow') ?? []) {
        listener({
          duration: 0,
          endCoordinates: { screenX: 0, screenY: 500, width: 400, height: 300 }
        })
      }
    })
    expect(current).toEqual({ height: 300, visible: true })

    await act(async () => {
      for (const listener of appStateListeners) listener('background')
    })
    expect(current).toEqual({ height: 0, visible: false })
    await act(async () => renderer.unmount())
  })
})
