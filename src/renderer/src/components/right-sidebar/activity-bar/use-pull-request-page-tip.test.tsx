// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { usePullRequestPageTip } from './use-pull-request-page-tip'

const initial = useAppStore.getState()

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('api', { ui: { set: vi.fn(async () => {}) } })
  document.body.innerHTML = '<button data-activity-item-id="checks"></button>'
  document.querySelector('button')!.getBoundingClientRect = () => new DOMRect(0, 0, 28, 28)
  useAppStore.setState({ persistedUIReady: true, contextualToursSeenIds: [] })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.innerHTML = ''
  useAppStore.setState(initial, true)
})

it('shows the PR view tip once and never again after it is dismissed', () => {
  const { rerender, unmount } = renderHook(({ shows }) => usePullRequestPageTip(shows), {
    initialProps: { shows: false }
  })
  act(() => void vi.runAllTimers())
  expect(useAppStore.getState().activeContextualTourId).toBeNull()

  rerender({ shows: true })
  act(() => void vi.runAllTimers())
  expect(useAppStore.getState().activeContextualTourId).toBe('pull-request-page')

  act(() => useAppStore.getState().dismissContextualTour('pull-request-page'))
  expect(useAppStore.getState().contextualToursSeenIds).toContain('pull-request-page')
  unmount()

  // A later visit to a workspace with a PR stays quiet.
  renderHook(() => usePullRequestPageTip(true))
  act(() => void vi.runAllTimers())
  expect(useAppStore.getState().activeContextualTourId).toBeNull()
})

it('shows the tip once a tour that blocked the first PR visit closes', () => {
  useAppStore.setState({ activeContextualTourId: 'browser' })
  renderHook(() => usePullRequestPageTip(true))
  act(() => void vi.runAllTimers())
  expect(useAppStore.getState().activeContextualTourId).toBe('browser')

  act(() => useAppStore.setState({ activeContextualTourId: null }))
  act(() => void vi.runAllTimers())
  expect(useAppStore.getState().activeContextualTourId).toBe('pull-request-page')
})

it('hides a shown tip once its tab leaves the screen', () => {
  const { rerender } = renderHook(({ shows }) => usePullRequestPageTip(shows), {
    initialProps: { shows: true }
  })
  act(() => void vi.runAllTimers())
  expect(useAppStore.getState().activeContextualTourId).toBe('pull-request-page')

  // Sidebar closed, tab moved under More, or a workspace without a PR.
  rerender({ shows: false })
  expect(useAppStore.getState().activeContextualTourSuppressed).toBe(true)
})
