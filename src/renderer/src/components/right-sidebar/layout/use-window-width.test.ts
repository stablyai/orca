// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { useWindowWidth } from './use-window-width'

const innerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth')

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 })
})

afterEach(() => {
  Reflect.deleteProperty(globalThis, '__ORCA_WEB_CLIENT__')
  Reflect.deleteProperty(window, 'innerWidth')
  if (innerWidth) {
    Object.defineProperty(window, 'innerWidth', innerWidth)
  }
  useAppStore.setState({ uiZoomLevel: 0 })
})

describe('the window width the right sidebar clamps to', () => {
  it('follows panel zoom in the web client, whose CSS zoom innerWidth ignores', () => {
    Reflect.set(globalThis, '__ORCA_WEB_CLIENT__', true)
    const { result } = renderHook(() => useWindowWidth())
    expect(result.current).toBe(1000)
    act(() => useAppStore.setState({ uiZoomLevel: 2 }))
    expect(result.current).toBeCloseTo(694.44, 2)
  })

  it('keeps innerWidth on desktop, where Electron zoom already reports CSS pixels', () => {
    useAppStore.setState({ uiZoomLevel: 2 })
    expect(renderHook(() => useWindowWidth()).result.current).toBe(1000)
  })
})
