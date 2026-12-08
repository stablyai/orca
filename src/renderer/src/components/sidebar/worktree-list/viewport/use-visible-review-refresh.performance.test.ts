// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { RenderRow } from '../listing/render-row'
import { useVisiblePrRefreshReporting } from './use-visible-review-refresh'

vi.mock('@/store', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

beforeEach(() => {
  useAppStore.setState({ visibleReviewCardWorktreeIds: [] })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup() {
  type Entry = Pick<IntersectionObserverEntry, 'target' | 'intersectionRect' | 'intersectionRatio'>
  let deliver: (entries: Entry[]) => void = () => {
    throw new Error('No card observer installed')
  }
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: typeof deliver) {
        deliver = callback
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): Entry[] {
        return []
      }
    }
  )
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const scroll = document.createElement('div')
  const scrollRef = { current: scroll }
  const queries = vi.spyOn(scroll, 'querySelectorAll')
  const setRange = (ids: string[]) => {
    const targets = ids.map((id) => {
      const option = document.createElement('div')
      option.dataset.worktreeId = id
      return option
    })
    scroll.replaceChildren(...targets)
    const renderRows: RenderRow[] = ids.map((id) => ({
      type: 'item',
      rowKey: id,
      sectionKey: 'review',
      worktree: makeWorktree({ id, repoId: 'repo', branch: 'refs/heads/review' }),
      repo: undefined,
      depth: 0,
      groupDepth: 0,
      isLastLineageChild: false,
      lineageChildCount: 0
    }))
    const virtualItems = ids.map((key, index) => ({
      key,
      index,
      start: index * 60,
      end: (index + 1) * 60,
      size: 60,
      lane: 0
    }))
    return { targets, renderRows, virtualItems }
  }
  const initialRange = setRange(['old'])
  const { rerender } = renderHook(
    (range: ReturnType<typeof setRange>) =>
      useVisiblePrRefreshReporting({
        currentWorktreeId: null,
        worktreeMap: new Map(),
        groupBy: 'pr-status',
        newCardStyle: false,
        scrollRef,
        renderRows: range.renderRows,
        virtualItems: range.virtualItems
      }),
    { initialProps: initialRange }
  )
  const intersect = (target: Element, visible = true) =>
    act(() =>
      deliver([
        {
          target,
          intersectionRect: new DOMRect(0, 0, 100, visible ? 60 : 0),
          intersectionRatio: visible ? 1 : 0
        }
      ])
    )
  const setVisibility = (state: DocumentVisibilityState) => {
    visibility.mockReturnValue(state)
    act(() => document.dispatchEvent(new Event('visibilitychange')))
  }
  intersect(initialRange.targets[0])
  expect(useAppStore.getState().visibleReviewCardWorktreeIds).toEqual(['old'])
  return { queries, rerender, setRange, intersect, setVisibility, initialRange }
}

it('skips hidden-sidebar queries and resumes with the latest range when shown', () => {
  const { queries, rerender, setRange, intersect, setVisibility } = setup()
  setVisibility('hidden')
  queries.mockClear()
  const hiddenRange = setRange(['latest'])
  rerender(hiddenRange)
  expect(queries).toHaveBeenCalledTimes(0)
  expect(useAppStore.getState().visibleReviewCardWorktreeIds).toEqual([])

  setVisibility('visible')
  intersect(hiddenRange.targets[0])
  expect(useAppStore.getState().visibleReviewCardWorktreeIds).toEqual(['latest'])
})

it('publishes one settled set after a disjoint jump, even when stale and partial entries arrive', () => {
  const { rerender, setRange, intersect, initialRange } = setup()
  const publications: (readonly string[])[] = []
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    if (state.visibleReviewCardWorktreeIds !== previous.visibleReviewCardWorktreeIds) {
      publications.push(state.visibleReviewCardWorktreeIds)
    }
  })
  try {
    const destination = setRange(['destination', 'overscan'])
    rerender(destination)
    intersect(initialRange.targets[0])
    intersect(destination.targets[0])
    expect(publications).toEqual([])

    intersect(destination.targets[1], false)
    expect(publications).toEqual([['destination']])
  } finally {
    unsubscribe()
  }
})
