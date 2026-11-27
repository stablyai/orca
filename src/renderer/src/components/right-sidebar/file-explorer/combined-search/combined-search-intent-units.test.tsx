// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import type React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import { buildSearchRows } from '../content-search/search-rows'
import { useClearNameFilterForReveal } from '../navigation/use-clear-name-filter-for-reveal'
import { getCombinedSearchAnnouncement } from './combined-search-announcement'
import { createCombinedSearchRows, type CombinedSearchRowModel } from './combined-search-rows'
import { TextSearchAnnouncer } from './CombinedSearchResults'
import { findNameMatches } from './name-match-results'
import { useCombinedSearchNavigation } from './use-combined-search-navigation'

const initial = useAppStore.getState()

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

function textResult(totalMatches: number, truncated = false): SearchResult {
  return {
    totalMatches,
    truncated,
    files:
      totalMatches === 0
        ? []
        : [
            {
              filePath: '/repo/a.ts',
              relativePath: 'a.ts',
              matches: Array.from({ length: totalMatches }, (_, index) => ({
                line: index + 1,
                column: 1,
                matchLength: 4,
                lineContent: 'cart'
              }))
            }
          ]
  }
}

const NAMES = findNameMatches({
  relativePaths: ['src/cart.ts'],
  query: 'cart',
  worktreePath: '/repo',
  displayRootPath: '/repo',
  showDotfiles: true,
  limit: 5
})

function rows(result: SearchResult | null, names = NAMES): CombinedSearchRowModel {
  return createCombinedSearchRows({
    names,
    canSearchText: true,
    textResult: result,
    textRows: buildSearchRows(result, new Set()),
    textPending: false
  })
}

const SETTLED = {
  settledGeneration: 3,
  textQueryActive: true,
  textPending: false,
  deferredLagging: false,
  deferredIsLive: true,
  namesSettled: true
}

describe('text outcome announcements', () => {
  it('T-ANN-2: counts with plurals, marks cut-short counts, and reads the visible refine text', () => {
    expect(getCombinedSearchAnnouncement({ ...SETTLED, model: rows(textResult(1)) })?.message).toBe(
      '1 text match'
    )
    expect(getCombinedSearchAnnouncement({ ...SETTLED, model: rows(textResult(3)) })?.message).toBe(
      '3 text matches'
    )
    expect(
      getCombinedSearchAnnouncement({ ...SETTLED, model: rows(textResult(3, true)) })?.message
    ).toBe('3+ text matches')
    expect(
      getCombinedSearchAnnouncement({ ...SETTLED, model: rows(textResult(0, true)) })?.message
    ).toBe('Too many matches')
    expect(getCombinedSearchAnnouncement({ ...SETTLED, model: rows(textResult(0)) })?.message).toBe(
      'No matches'
    )
    expect(
      getCombinedSearchAnnouncement({
        ...SETTLED,
        model: rows(textResult(0), { total: 0, matches: [] })
      })?.message
    ).toBe('No results')
  })

  it('T-ANN-3: says nothing while typing, pending, or without text intent', () => {
    const model = rows(textResult(3))
    expect(getCombinedSearchAnnouncement({ ...SETTLED, textPending: true, model })).toBeNull()
    expect(getCombinedSearchAnnouncement({ ...SETTLED, textQueryActive: false, model })).toBeNull()
    expect(getCombinedSearchAnnouncement({ ...SETTLED, settledGeneration: 0, model })).toBeNull()
  })

  it('T-ANN-5: waits for names before choosing between No matches and No results', () => {
    const model = rows(textResult(0), { total: 0, matches: [] })
    expect(getCombinedSearchAnnouncement({ ...SETTLED, namesSettled: false, model })).toBeNull()
  })

  it('T-ANN-6: waits for the deferred rows to arrive', () => {
    const model = rows(textResult(3))
    expect(getCombinedSearchAnnouncement({ ...SETTLED, deferredLagging: true, model })).toBeNull()
  })

  it('keys an announcement by its scan, so equal outcomes of two scans differ', () => {
    const model = rows(textResult(3))
    const first = getCombinedSearchAnnouncement({ ...SETTLED, model })
    const second = getCombinedSearchAnnouncement({ ...SETTLED, settledGeneration: 4, model })
    expect(first?.message).toBe(second?.message)
    expect(first?.key).not.toBe(second?.key)
  })
})

describe('the live region', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame']
    })
    useAppStore.setState({ activeWorktreeId: 'wt-ann' })
    useAppStore.getState().updateFileSearchState('wt-ann', { searchRevision: 7 })
  })

  function region(container: HTMLElement): string {
    return container.querySelector('[aria-live="polite"]')?.textContent ?? ''
  }

  function frame(): void {
    act(() => {
      vi.advanceTimersToNextFrame()
    })
  }

  function Announcer(props: { announcementKey: string | null; revision?: number }) {
    return (
      <TextSearchAnnouncer
        announcement={
          props.announcementKey ? { key: props.announcementKey, message: '3 text matches' } : null
        }
        revision={props.revision ?? 7}
        worktreeId="wt-ann"
      />
    )
  }

  it('T-ANN-1: announces an equal message again for a newer scan, clearing in between', () => {
    const { container, rerender } = render(<Announcer announcementKey="1:3 text matches" />)
    frame()
    frame()
    expect(region(container)).toBe('3 text matches')
    rerender(<Announcer announcementKey="2:3 text matches" />)
    frame()
    expect(region(container)).toBe('')
    frame()
    expect(region(container)).toBe('3 text matches')
  })

  it('T-ANN-4: an edit before the second frame cancels the announcement', () => {
    const { container, rerender } = render(<Announcer announcementKey="1:3 text matches" />)
    frame()
    rerender(<Announcer announcementKey={null} />)
    frame()
    frame()
    expect(region(container)).toBe('')
  })

  it('drops an announcement when a seed lands between its frames', () => {
    const { container } = render(<Announcer announcementKey="1:3 text matches" />)
    frame()
    act(() => useAppStore.getState().showRightSidebarSearch({ query: 'other' }))
    frame()
    expect(region(container)).toBe('')
  })
})

describe('keyboard highlight after Search text', () => {
  it('T-KEY-2: an arrow press with nothing to select clears the text-first highlight', () => {
    const pendingModel = createCombinedSearchRows({
      names: { total: 0, matches: [] },
      textResult: null,
      textRows: [],
      textPending: true
    })
    const text = textResult(1)
    const arrivedModel = createCombinedSearchRows({
      names: NAMES,
      textResult: text,
      textRows: buildSearchRows(text, new Set()),
      textPending: false
    })
    const openRow = vi.fn()
    const { result, rerender } = renderHook(
      ({ model }: { model: CombinedSearchRowModel }) =>
        useCombinedSearchNavigation({
          query: 'cart',
          editGeneration: 1,
          model,
          namesLoading: false,
          inputRef: { current: null },
          clearQuery: () => undefined,
          retireLatch: () => undefined,
          openRow,
          onSearchText: () => undefined
        }),
      { initialProps: { model: pendingModel } }
    )
    act(() => result.current.activateRow({ type: 'search-text' }, 3))
    expect(openRow).toHaveBeenCalledTimes(1)
    act(() =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the fields this fake event sets.
      result.current.handleKeyDown({
        key: 'ArrowDown',
        nativeEvent: { isComposing: false },
        preventDefault: () => undefined,
        stopPropagation: () => undefined
      } as unknown as React.KeyboardEvent<HTMLInputElement>)
    )
    rerender({ model: arrivedModel })
    // The fallback, the top name, not the first text row the cleared highlight would pick.
    expect(arrivedModel.getKey(result.current.activeIndex)).toBe('name:src/cart.ts')
  })
})

describe('Reveal leaves search', () => {
  it('drops text intent even when the field is empty', () => {
    useAppStore.setState({ activeWorktreeId: 'wt-reveal' })
    const retireLatch = vi.fn()
    const clearQuery = vi.fn()
    renderHook(() =>
      useClearNameFilterForReveal({
        activeWorktreeId: 'wt-reveal',
        hasQuery: false,
        clearQuery,
        retireLatch
      })
    )
    act(() => useAppStore.getState().revealInExplorer('wt-reveal', '/repo/a.ts'))
    expect(retireLatch).toHaveBeenCalledTimes(1)
    expect(clearQuery).not.toHaveBeenCalled()
  })
})
