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
import { CombinedSearchRowView } from './CombinedSearchRowView'
import { TextSearchAnnouncer } from './CombinedSearchResults'
import type { NameMatchRowActions } from './use-name-match-row-actions'
import { findNameMatches, prepareNameMatchCandidates } from './name-match-results'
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
  candidates: prepareNameMatchCandidates(['src/cart.ts'], '/repo'),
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
  it('counts with plurals, marks cut-short counts, and reads the visible refine text', () => {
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

  it('says nothing while typing, pending, or without text intent', () => {
    const model = rows(textResult(3))
    expect(getCombinedSearchAnnouncement({ ...SETTLED, textPending: true, model })).toBeNull()
    expect(getCombinedSearchAnnouncement({ ...SETTLED, textQueryActive: false, model })).toBeNull()
    expect(getCombinedSearchAnnouncement({ ...SETTLED, settledGeneration: 0, model })).toBeNull()
  })

  it('waits for names before choosing between No matches and No results', () => {
    const model = rows(textResult(0), { total: 0, matches: [] })
    expect(getCombinedSearchAnnouncement({ ...SETTLED, namesSettled: false, model })).toBeNull()
  })

  it('waits for the deferred rows to arrive', () => {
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

  it('announces an equal message again for a newer scan, clearing in between', () => {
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

  it('an edit before the second frame cancels the announcement', () => {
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
  it('an arrow press with nothing to select clears the text-first highlight', () => {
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
          canSearchText: true,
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

const ROW_ACTIONS_STUB: NameMatchRowActions = {
  open: () => undefined,
  revealFolder: () => undefined,
  copyPaths: () => undefined,
  startNew: () => undefined,
  startRename: () => undefined,
  duplicate: () => undefined,
  requestDelete: () => undefined,
  dragStart: () => undefined,
  canOpenInOrcaBrowser: () => false,
  deleteShortcutLabel: '⌘⌫',
  connectionId: null,
  runtimeDownloadContext: null
}

describe('combined search row presentation and accessibility', () => {
  it('truncates deep scoped folder headings while preserving the tail, full title, and count', () => {
    const deepScope = 'packages/web/src/features/checkout/components/shopping-cart/hooks'
    const { container, rerender } = render(
      <CombinedSearchRowView
        row={{ type: 'section', section: 'files', count: '2' }}
        index={0}
        active={false}
        onActivate={() => undefined}
        scopeLabel={deepScope}
        query="cart"
        rowActions={ROW_ACTIONS_STUB}
        toNode={() => null}
        workspaceId={null}
        onMenuClosed={() => undefined}
      />
    )
    const rowEl = container.firstElementChild
    const labelEl = rowEl?.children[0]
    const countEl = rowEl?.children[1]
    expect(rowEl?.className).toContain('gap-2')
    expect(labelEl?.className).toContain('min-w-0')
    expect(labelEl?.className).toContain('truncate')
    expect(labelEl?.textContent).toBe('Files in …/shopping-cart/hooks')
    expect(labelEl?.getAttribute('title')).toBe(`Files in ${deepScope}`)
    expect(countEl?.className).toContain('shrink-0')
    expect(countEl?.textContent).toBe('2')

    rerender(
      <CombinedSearchRowView
        row={{ type: 'section', section: 'files', count: '5' }}
        index={0}
        active={false}
        onActivate={() => undefined}
        scopeLabel="src/cart"
        query="cart"
        rowActions={ROW_ACTIONS_STUB}
        toNode={() => null}
        workspaceId={null}
        onMenuClosed={() => undefined}
      />
    )
    const shortLabel = container.firstElementChild?.children[0]
    expect(shortLabel?.textContent).toBe('Files in src/cart')
    expect(shortLabel?.getAttribute('title')).toBe('Files in src/cart')
  })

  it('keeps non-muted error rows on one truncated line with raw detail only in title', () => {
    const rawDetail =
      "Error invoking remote method 'fs:search': ripgrep exited with code 2\npermission denied while scanning /workspace/private"
    const { container } = render(
      <CombinedSearchRowView
        row={{ type: 'error', section: 'text', message: rawDetail }}
        index={1}
        active={false}
        onActivate={() => undefined}
        query="cart"
        rowActions={ROW_ACTIONS_STUB}
        toNode={() => null}
        workspaceId={null}
        onMenuClosed={() => undefined}
      />
    )
    const rowEl = container.firstElementChild
    const labelEl = rowEl?.firstElementChild
    expect(rowEl?.className).toContain('h-6')
    expect(rowEl?.className).not.toContain('whitespace-pre-wrap')
    expect(rowEl?.className).not.toContain('break-words')
    expect(labelEl?.className).toContain('truncate')
    expect(labelEl?.textContent).toBe('Search failed')
    expect(labelEl?.getAttribute('title')).toBe(rawDetail)
  })

  it('conveys file folder and expansion state in the option accessible name without aria-expanded', () => {
    const fileResult = {
      filePath: '/repo/src/cart/CartDrawer.tsx',
      relativePath: 'src/cart/CartDrawer.tsx',
      matches: [
        { line: 9, column: 1, matchLength: 4, lineContent: 'const cart = 1' },
        { line: 10, column: 1, matchLength: 4, lineContent: 'const cart2 = 2' },
        { line: 120, column: 3, matchLength: 4, lineContent: '  return cart' }
      ]
    }
    const { container, rerender } = render(
      <CombinedSearchRowView
        row={{ type: 'file', fileResult, collapsed: false }}
        index={2}
        active={false}
        onActivate={() => undefined}
        query="cart"
        rowActions={ROW_ACTIONS_STUB}
        toNode={() => null}
        workspaceId={null}
        onMenuClosed={() => undefined}
      />
    )
    const expandedOption = container.querySelector('[role="option"]')
    expect(expandedOption?.getAttribute('aria-expanded')).toBeNull()
    expect(expandedOption?.getAttribute('aria-label')).toBe(
      'CartDrawer.tsx, src/cart, 3 matches, expanded'
    )

    rerender(
      <CombinedSearchRowView
        row={{ type: 'file', fileResult, collapsed: true }}
        index={2}
        active={false}
        onActivate={() => undefined}
        query="cart"
        rowActions={ROW_ACTIONS_STUB}
        toNode={() => null}
        workspaceId={null}
        onMenuClosed={() => undefined}
      />
    )
    const collapsedOption = container.querySelector('[role="option"]')
    expect(collapsedOption?.getAttribute('aria-expanded')).toBeNull()
    expect(collapsedOption?.getAttribute('aria-label')).toBe(
      'CartDrawer.tsx, src/cart, 3 matches, collapsed'
    )
  })

  it('distinguishes duplicate basenames by parent folder and omits folder separator at root', () => {
    const fileA = {
      filePath: '/repo/src/a/index.ts',
      relativePath: 'src/a/index.ts',
      matches: [{ line: 1, column: 1, matchLength: 4, lineContent: 'cart' }]
    }
    const fileB = {
      filePath: '/repo/src/b/index.ts',
      relativePath: 'src/b/index.ts',
      matches: [{ line: 1, column: 1, matchLength: 4, lineContent: 'cart' }]
    }
    const rootFile = {
      filePath: '/repo/index.ts',
      relativePath: 'index.ts',
      matches: [{ line: 1, column: 1, matchLength: 4, lineContent: 'cart' }]
    }
    const { container } = render(
      <>
        <CombinedSearchRowView
          row={{ type: 'file', fileResult: fileA, collapsed: false }}
          index={0}
          active={false}
          onActivate={() => undefined}
          query="cart"
          rowActions={ROW_ACTIONS_STUB}
          toNode={() => null}
          workspaceId={null}
          onMenuClosed={() => undefined}
        />
        <CombinedSearchRowView
          row={{ type: 'file', fileResult: fileB, collapsed: false }}
          index={1}
          active={false}
          onActivate={() => undefined}
          query="cart"
          rowActions={ROW_ACTIONS_STUB}
          toNode={() => null}
          workspaceId={null}
          onMenuClosed={() => undefined}
        />
        <CombinedSearchRowView
          row={{ type: 'file', fileResult: rootFile, collapsed: true }}
          index={2}
          active={false}
          onActivate={() => undefined}
          query="cart"
          rowActions={ROW_ACTIONS_STUB}
          toNode={() => null}
          workspaceId={null}
          onMenuClosed={() => undefined}
        />
      </>
    )
    const options = Array.from(container.querySelectorAll('[role="option"]'))
    expect(options).toHaveLength(3)
    for (const option of options) {
      expect(option.getAttribute('aria-expanded')).toBeNull()
    }
    const labelA = options[0].getAttribute('aria-label')
    const labelB = options[1].getAttribute('aria-label')
    const rootLabel = options[2].getAttribute('aria-label')
    expect(labelA).toBe('index.ts, src/a, 1 match, expanded')
    expect(labelB).toBe('index.ts, src/b, 1 match, expanded')
    expect(labelA).not.toBe(labelB)
    expect(rootLabel).toBe('index.ts, 1 match, collapsed')
    expect(rootLabel).not.toContain(', ,')
  })

  it('aligns match line numbers to the file max digit width and exposes accessible match labels', () => {
    const fileResult = {
      filePath: '/repo/src/cart/CartDrawer.tsx',
      relativePath: 'src/cart/CartDrawer.tsx',
      matches: [
        { line: 9, column: 7, matchLength: 4, lineContent: 'const cart = 1' },
        { line: 10, column: 7, matchLength: 4, lineContent: 'const cart2 = 2' },
        { line: 120, column: 10, matchLength: 4, lineContent: '  return cart.total' }
      ]
    }
    const { container } = render(
      <>
        {fileResult.matches.map((match, matchIndex) => (
          <CombinedSearchRowView
            key={match.line}
            row={{ type: 'match', fileResult, match, matchIndex }}
            index={matchIndex}
            active={false}
            onActivate={() => undefined}
            query="cart"
            rowActions={ROW_ACTIONS_STUB}
            toNode={() => null}
            workspaceId={null}
            onMenuClosed={() => undefined}
          />
        ))}
      </>
    )
    const options = Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'))
    expect(options).toHaveLength(3)
    for (const option of options) {
      const lineSpan = option.firstElementChild
      expect(lineSpan).toBeInstanceOf(HTMLElement)
      if (lineSpan instanceof HTMLElement) {
        expect(lineSpan.style.minWidth).toBe('3ch')
      }
      expect(lineSpan?.className).toContain('text-right')
      expect(lineSpan?.className).toContain('tabular-nums')
    }
    expect(options[0].getAttribute('aria-label')).toBe('Line 9: const cart = 1')
    expect(options[2].getAttribute('aria-label')).toBe('Line 120: return cart.total')
  })
})
