// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'
import type { VirtualMarkdownPreviewNavigation } from '../viewport/use-markdown-preview-navigation'
import { useMarkdownPreviewMatchNavigation } from './use-markdown-preview-match-navigation'

afterEach(cleanup)

function foundation(domMatches: number, matchCount = domMatches) {
  const setActiveMatchIndex = vi.fn()
  const setSearchRevision = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these four fields.
  const value = {
    matchCount,
    matchesRef: { current: Array.from({ length: domMatches }, () => new Range()) },
    setActiveMatchIndex,
    setSearchRevision
  } as unknown as MarkdownPreviewFoundation
  return { value, setActiveMatchIndex, setSearchRevision }
}

it('reruns the reveal when stepping wraps onto the only match', () => {
  const { value, setActiveMatchIndex, setSearchRevision } = foundation(1)
  const move = renderHook(() => useMarkdownPreviewMatchNavigation(value, false)).result.current
  expect(move(1)).toBe(true)
  const step = setActiveMatchIndex.mock.calls[0][0] as (cur: number) => number
  expect(step(0)).toBe(0)
  expect(setSearchRevision).toHaveBeenCalledOnce()
})

it('reports no move without matches', () => {
  const { value, setActiveMatchIndex } = foundation(0)
  const move = renderHook(() => useMarkdownPreviewMatchNavigation(value, false)).result.current
  expect(move(-1)).toBe(false)
  expect(setActiveMatchIndex).not.toHaveBeenCalled()
})

it('lets a large preview step only once its navigator is mounted', () => {
  const { value, setActiveMatchIndex } = foundation(0, 4)
  const navigationRef = { current: null as VirtualMarkdownPreviewNavigation | null }
  const move = renderHook(() => useMarkdownPreviewMatchNavigation(value, true, navigationRef))
    .result.current
  // A stale count while the virtual document is loading (or failed) must not claim the chord.
  expect(move(1)).toBe(false)
  expect(setActiveMatchIndex).not.toHaveBeenCalled()
  const search = vi.fn()
  navigationRef.current = { anchor: () => false, sourceLine: () => false, search }
  expect(move(1)).toBe(true)
  expect(search).toHaveBeenCalledOnce()
})
