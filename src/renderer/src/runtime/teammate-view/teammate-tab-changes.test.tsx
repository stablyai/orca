// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { useTeammateTabChanges } from './teammate-tab-changes'
import { useTeammateViewMirror } from './teammate-view-mirror'
import { frame, HOME, ownerWithATab, VIEW } from './teammate-view.test-fixture'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps a teammate’s new-tab baseline current while their workspace shows, panel open or not', async () => {
  ownerWithATab()
  const streams: ((response: unknown) => void)[] = []
  vi.stubGlobal('api', {
    ...window.api,
    runtime: {
      ...window.api?.runtime,
      call: vi.fn(async () => ({ ok: true, result: {} })),
      subscribe: vi.fn(async (_request: unknown, onResponse: (response: unknown) => void) => {
        streams.push(onResponse)
        return { unsubscribe: vi.fn() }
      })
    }
  })
  const send = (stream: number, tabIds: string[], changedAt?: number) =>
    act(() =>
      streams[stream]?.({
        ok: true,
        result: {
          type: 'updated',
          ...frame,
          tabs: frame.tabs.filter((tab) => tabIds.includes(tab.id)),
          ...(changedAt === undefined ? {} : { tabListChangedAt: changedAt })
        }
      })
    )

  const panel = renderHook(() => useTeammateTabChanges([VIEW]))
  await vi.waitFor(() => expect(streams).toHaveLength(1))
  send(0, ['doc-1'], 5)
  expect(panel.result.current.changedAt.get(VIEW)).toBe(5)
  expect(panel.result.current.fresh.has(VIEW)).toBe(false)
  send(0, ['doc-1', 'page-1'], 6)
  expect(panel.result.current.fresh.has(VIEW)).toBe(true)
  // An older host sends no time: the panel falls back on its own.
  send(0, ['doc-1', 'page-1'])
  expect(panel.result.current.changedAt.has(VIEW)).toBe(false)
  panel.unmount()

  // Viewed with the panel closed: they open a terminal the owner sees there.
  const mirror = renderHook(() => useTeammateViewMirror())
  act(() => useAppStore.getState().setTeammateView(HOME, VIEW))
  await vi.waitFor(() => expect(streams).toHaveLength(2))
  send(1, ['tab-1::leaf-1', 'doc-1', 'page-1'], 7)
  act(() => useAppStore.getState().setTeammateView(HOME, null))
  mirror.unmount()

  const again = renderHook(() => useTeammateTabChanges([VIEW]))
  await vi.waitFor(() => expect(streams).toHaveLength(3))
  send(2, ['tab-1::leaf-1', 'doc-1', 'page-1'], 7)
  expect(again.result.current.fresh.has(VIEW)).toBe(false)
  again.unmount()
})
