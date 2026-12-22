// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { StoreApi } from 'zustand'

const placementStore = vi.hoisted(() => ({
  current: null as StoreApi<{ rightSidebarPlacement: string }> | null
}))

vi.mock('@/store/use-app-store-keys', async () => {
  const { create: createStore } = await import('zustand')
  const store = createStore<{ rightSidebarPlacement: string }>()(() => ({
    rightSidebarPlacement: 'top'
  }))
  placementStore.current = store
  return { useAppStoreKey: (key: 'rightSidebarPlacement') => store((s) => s[key]) }
})

import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import { useRightSidebarOnTop } from './right-sidebar-placement'

const setPlacement = (placement: string): void =>
  act(() => {
    placementStore.current!.setState({ rightSidebarPlacement: placement })
  })

const setWindowSize = (width: number, height: number): void =>
  act(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
    window.dispatchEvent(new Event('resize'))
  })

afterEach(() => {
  act(() => usePluginViewCaptureStore.getState().end())
  setPlacement('top')
  setWindowSize(1024, 768)
})

it('follows the placement outside a shot', () => {
  const { result } = renderHook(() => useRightSidebarOnTop())
  expect(result.current).toBe(true)
  setPlacement('right')
  expect(result.current).toBe(false)
})

it('keeps the panel where it was measured while a shot runs, then follows the placement again', () => {
  const { result } = renderHook(() => useRightSidebarOnTop())
  act(() => usePluginViewCaptureStore.getState().begin({ panelWidth: null, dark: null }))
  expect(result.current).toBe(true)
  setPlacement('right')
  expect(result.current).toBe(true)
  act(() => usePluginViewCaptureStore.getState().end())
  expect(result.current).toBe(false)
})

it('pins afresh when a new shot begins before the previous one ended', () => {
  const { result } = renderHook(() => useRightSidebarOnTop())
  act(() => usePluginViewCaptureStore.getState().begin({ panelWidth: null, dark: null }))
  expect(result.current).toBe(true)
  setPlacement('right')
  act(() => usePluginViewCaptureStore.getState().begin({ panelWidth: null, dark: null }))
  expect(result.current).toBe(false)
})

it('puts the panel above the workspace in a portrait window under auto, and follows resizes', () => {
  setWindowSize(800, 1200)
  setPlacement('auto')
  const { result } = renderHook(() => useRightSidebarOnTop())
  expect(result.current).toBe(true)
  setWindowSize(1200, 800)
  expect(result.current).toBe(false)
  setWindowSize(800, 1200)
  expect(result.current).toBe(true)
})

it('keeps the panel beside a landscape window under auto', () => {
  setWindowSize(1200, 800)
  setPlacement('auto')
  const { result } = renderHook(() => useRightSidebarOnTop())
  expect(result.current).toBe(false)
  setWindowSize(800, 1200)
  expect(result.current).toBe(true)
})

it('keeps the panel beside the workspace while a shot asks for a width, even in a portrait window', () => {
  setWindowSize(800, 1200)
  setPlacement('auto')
  const { result } = renderHook(() => useRightSidebarOnTop())
  expect(result.current).toBe(true)
  act(() => usePluginViewCaptureStore.getState().begin({ panelWidth: 400, dark: null }))
  expect(result.current).toBe(false)
  act(() => usePluginViewCaptureStore.getState().end())
  expect(result.current).toBe(true)
})
