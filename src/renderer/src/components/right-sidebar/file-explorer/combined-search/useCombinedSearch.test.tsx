// @vitest-environment happy-dom
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { buildWorktreeRenameState } from '@/store/slices/worktrees/session/worktree-identity-rename-state'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import { getInitialSearchDraft } from './use-search-draft-lifecycle'
import { useCombinedSearch } from './useCombinedSearch'

const initial = useAppStore.getState()
const pending: {
  query: string
  resolve: (result: SearchResult) => void
  reject: (error: Error) => void
}[] = []
const noop = (): void => {}

function resultFor(query: string): SearchResult {
  return {
    totalMatches: 1,
    truncated: false,
    files: [
      {
        filePath: `/repo/${query}.ts`,
        relativePath: `${query}.ts`,
        matches: [{ line: 1, column: 1, matchLength: query.length, lineContent: query }]
      }
    ]
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  pending.length = 0
  Object.assign(window, {
    api: {
      ...window.api,
      fs: {
        search: (options: { query: string }) =>
          new Promise<SearchResult>((resolve, reject) =>
            pending.push({ query: options.query, resolve, reject })
          ),
        cancelSearch: async () => undefined
      }
    }
  })
})

afterEach(() => {
  cleanup()
  mounted.field = null
  mounted.renders = []
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

/** The search field as the Files pane mounts it: keyed per worktree, opening on its initial draft. */
function renderField(worktreeId: string, foldersPending = () => false) {
  return renderHook(() => {
    const [start] = useState(() => getInitialSearchDraft(worktreeId))
    const [query, setQuery] = useState(start.text)
    return useCombinedSearch({
      activeWorktreeId: worktreeId,
      worktreePath: '/repo',
      query,
      setQuery,
      nameMatches: query.trim() ? { total: 0, matches: [] } : null,
      folderMatches: { total: 0, matches: [], pending: foldersPending() },
      namesLoading: false,
      namesError: null,
      onOpenName: noop,
      onShowAllNames: noop,
      initial: start
    })
  })
}

type Field = ReturnType<typeof renderField>['result']

type FieldState = ReturnType<typeof useCombinedSearch>
const mounted: { field: FieldState | null; renders: string[] } = { field: null, renders: [] }

function FieldHost({
  worktreeId,
  worktreePath = '/repo'
}: {
  worktreeId: string
  worktreePath?: string | null
}): null {
  const [start] = useState(() => getInitialSearchDraft(worktreeId))
  const [query, setQuery] = useState(start.text)
  mounted.field = useCombinedSearch({
    activeWorktreeId: worktreeId,
    worktreePath,
    query,
    setQuery,
    nameMatches: query.trim() ? { total: 0, matches: [] } : null,
    namesLoading: false,
    namesError: null,
    onOpenName: noop,
    onShowAllNames: noop,
    initial: start
  })
  const { model } = mounted.field.results
  mounted.renders.push(Array.from({ length: model.count }, (_, i) => model.getKey(i)).join(','))
  return null
}

function field(): FieldState {
  if (!mounted.field) {
    throw new Error('field not mounted')
  }
  return mounted.field
}

function textRowKeys(result: Field): string[] {
  const { model } = result.current.results
  return Array.from({ length: model.count }, (_, index) => model.getKey(index)).filter(
    (key) => key.startsWith('file:') || key.startsWith('match:')
  )
}

async function advanceFakeClock(ms = 300): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms)
  })
}

describe('combined search text state', () => {
  it('keeps the field loading until the folder walk settles', () => {
    let walking = true
    const { result, rerender } = renderField('wt-folders', () => walking)
    act(() => result.current.field.onQueryChange('folder'))
    expect(result.current.field.loading).toBe(true)
    walking = false
    rerender()
    expect(result.current.field.loading).toBe(false)
  })

  it('scans a one-character query seeded on a cold open exactly once', async () => {
    useAppStore.setState({ activeWorktreeId: 'wt-seed' })
    useAppStore.getState().showRightSidebarSearch({ query: 'x' })
    const { result } = renderField('wt-seed')
    expect(result.current.field.query).toBe('x')
    await advanceFakeClock(1000)
    expect(pending.map((request) => request.query)).toEqual(['x'])
    await act(async () => pending[0].resolve(resultFor('x')))
    expect(textRowKeys(result)).toEqual(['file:/repo/x.ts', 'match:/repo/x.ts:1:1:0'])
  })

  it('hides previous text rows on edit and waits for the next explicit scan', async () => {
    const { result } = renderField('wt-stale')
    act(() => result.current.field.onQueryChange('cart'))
    act(() => result.current.field.onSearchText())
    await advanceFakeClock()
    await act(async () => pending[0].resolve(resultFor('cart')))
    expect(textRowKeys(result)).toHaveLength(2)

    act(() => result.current.field.onQueryChange('cars'))
    expect(textRowKeys(result)).toEqual([])
    await advanceFakeClock()
    expect(pending.map((request) => request.query)).toEqual(['cart'])
    act(() => result.current.field.onSearchText())
    await advanceFakeClock()
    expect(pending.map((request) => request.query)).toEqual(['cart', 'cars'])
    expect(textRowKeys(result)).toEqual([])
    expect(result.current.field.loading).toBe(true)
  })

  it('reopens on the newest draft when the field is swapped in one update', async () => {
    // FileExplorer keys the pane by route owner, so an owner change replaces the field in one commit.
    const { rerender } = render(<FieldHost key="local" worktreeId="wt-remount" />)
    act(() => field().field.onQueryChange('cart'))
    act(() => field().field.onSearchText())
    await advanceFakeClock()
    await act(async () => pending[0].resolve(resultFor('cart')))
    act(() => field().field.onQueryChange('cars'))
    rerender(<FieldHost key="runtime" worktreeId="wt-remount" />)
    expect(field().field.query).toBe('cars')
    await advanceFakeClock()
    expect(pending.map((request) => request.query)).toEqual(['cart'])
  })

  it('renders no global miss between a scan settling and its rows arriving', async () => {
    render(<FieldHost worktreeId="wt-deferred" />)
    act(() => field().field.onQueryChange('cart'))
    act(() => field().field.onSearchText())
    await advanceFakeClock()
    await act(async () => pending[0].resolve(resultFor('cart')))
    expect(mounted.renders.filter((keys) => keys.includes('no-results'))).toEqual([])
    expect(mounted.renders.at(-1)).toContain('match:/repo/cart.ts')
  })

  it('admits a seeded one-character query only until it is edited away', async () => {
    useAppStore.setState({ activeWorktreeId: 'wt-short' })
    useAppStore.getState().showRightSidebarSearch({ query: 'x' })
    render(<FieldHost worktreeId="wt-short" />)
    await advanceFakeClock()
    act(() => field().field.onQueryChange('xy'))
    await advanceFakeClock()
    act(() => field().field.onQueryChange('x'))
    // Plain Find asks for text, but retyped one-character text is ordinary typing again.
    act(() => useAppStore.getState().showRightSidebarSearch())
    act(() => field().field.onSearchText())
    await advanceFakeClock(1000)
    expect(pending.map((request) => request.query)).toEqual(['x'])
  })

  it('retires a pending scan when an explicit Files route clears its draft', async () => {
    useAppStore.setState({ activeWorktreeId: 'wt-open-files' })
    render(<FieldHost worktreeId="wt-open-files" />)
    act(() => field().field.onQueryChange('cart'))
    act(() => field().field.onSearchText())
    act(() => useAppStore.getState().showRightSidebarFiles())
    await advanceFakeClock()

    expect(field().field.query).toBe('')
    expect(pending).toEqual([])
  })

  it('offers and runs a retry of a failed seeded one-character scan', async () => {
    useAppStore.setState({ activeWorktreeId: 'wt-short-retry' })
    useAppStore.getState().showRightSidebarSearch({ query: 'x' })
    render(<FieldHost worktreeId="wt-short-retry" />)
    await advanceFakeClock()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await act(async () => pending[0].reject(new Error('host went away')))
    logged.mockRestore()
    expect(mounted.renders.at(-1)).toContain('search-text')

    act(() => field().field.onSearchText())
    await advanceFakeClock()
    expect(pending.map((request) => request.query)).toEqual(['x', 'x'])
  })

  it('never revives a draft after its workspace entry is purged or renamed away and back', () => {
    const first = render(<FieldHost worktreeId="wt-a" />)
    act(() => field().field.onQueryChange('cart'))
    first.unmount()
    const moveEntry = (from: string, to: string) =>
      useAppStore.setState((state) => buildWorktreeRenameState(state, from, to))

    // Renamed away and back while no field is mounted to overwrite the old draft.
    moveEntry('wt-a', 'wt-b')
    moveEntry('wt-b', 'wt-a')
    const unmountedTrip = render(<FieldHost worktreeId="wt-a" />)
    expect(field().field.query).toBe('')
    act(() => field().field.onQueryChange('cart'))
    unmountedTrip.unmount()

    moveEntry('wt-a', 'wt-b')
    const renamed = render(<FieldHost worktreeId="wt-b" />)
    expect(field().field.query).toBe('')
    act(() => field().field.onQueryChange('zzz'))
    renamed.unmount()
    moveEntry('wt-b', 'wt-a')
    const back = render(<FieldHost worktreeId="wt-a" />)
    expect(field().field.query).toBe('')
    act(() => field().field.onQueryChange('fresh draft'))
    back.unmount()

    const beforePurge = render(<FieldHost worktreeId="wt-a" />)
    expect(field().field.query).toBe('fresh draft')
    beforePurge.unmount()

    useAppStore.setState((state) => {
      const { ['wt-a']: _purged, ...rest } = state.fileSearchStateByWorktree
      return { fileSearchStateByWorktree: rest }
    })
    render(<FieldHost worktreeId="wt-a" />)
    expect(field().field.query).toBe('')
    // Typing names alone never asked for file text.
    expect(pending).toEqual([])
  })

  it('says text search is unavailable instead of No results when the scan is skipped', async () => {
    render(<FieldHost worktreeId="wt-skip" worktreePath={null} />)
    act(() => field().field.onQueryChange('cart'))
    act(() => field().field.onSearchText())
    await advanceFakeClock()
    const keys = mounted.renders.at(-1) ?? ''
    expect(keys).toContain('error:text')
    expect(keys).not.toContain('no-results')
    expect(field().field.loading).toBe(false)
    expect(pending).toEqual([])
  })
})
