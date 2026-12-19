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

afterEach(() => {
  act(() => usePluginViewCaptureStore.getState().end())
  setPlacement('top')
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
