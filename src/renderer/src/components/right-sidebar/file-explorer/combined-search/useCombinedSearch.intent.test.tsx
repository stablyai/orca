// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import type React from 'react'
import { useLayoutEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import {
  createCompatibleRuntimeStatusResponse,
  createCompatibleRuntimeStatusResponseIfNeeded
} from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import { getCombinedSearchOptionId, type CombinedSearchRowModel } from './combined-search-rows'
import {
  findNameMatches,
  prepareNameMatchCandidates,
  type NameMatch,
  type NameMatchResults
} from './name-match-results'
import { getInitialSearchDraft } from './use-search-draft-lifecycle'
import { useCombinedSearch } from './useCombinedSearch'

const initial = useAppStore.getState()
const WT = 'wt-intent'
const requests: { query: string; caseSensitive: boolean; resolve: (r: SearchResult) => void }[] = []
const NO_NAMES: NameMatchResults = { total: 0, matches: [] }
const ignore = (): void => {}

function resultFor(query: string, hits = 1): SearchResult {
  return {
    totalMatches: hits,
    truncated: false,
    files:
      hits === 0
        ? []
        : [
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
  requests.length = 0
  useAppStore.setState({ activeWorktreeId: WT })
  Object.assign(window, {
    api: {
      ...window.api,
      fs: {
        search: (options: { query: string; caseSensitive: boolean }) =>
          new Promise<SearchResult>((resolve) =>
            requests.push({ query: options.query, caseSensitive: options.caseSensitive, resolve })
          ),
        cancelSearch: async () => undefined
      }
    }
  })
})

afterEach(() => {
  cleanup()
  mounted.field = null
  vi.useRealTimers()
  useAppStore.setState(initial, true)
})

type Host = {
  names?: 'hits' | 'none'
  worktreePath?: string | null
  nameQuerySkipped?: boolean
  onCommit?: (model: CombinedSearchRowModel) => void
  onOpenName?: (match: NameMatch, permanent: boolean) => void
}
const mounted: { field: ReturnType<typeof useCombinedSearch> | null } = { field: null }

function FieldHost({
  names = 'hits',
  worktreePath = '/repo',
  nameQuerySkipped,
  onCommit,
  onOpenName = ignore
}: Host): null {
  const [start] = useState(() => getInitialSearchDraft(WT))
  const [query, setQuery] = useState(start.text)
  const nameMatches = !query.trim()
    ? null
    : names === 'none'
      ? NO_NAMES
      : findNameMatches({
          candidates: prepareNameMatchCandidates(
            ['src/cart/cart.ts', 'src/cart/carts.ts'],
            '/repo'
          ),
          query: 'cart',
          worktreePath: '/repo',
          displayRootPath: '/repo',
          showDotfiles: true,
          limit: 5
        })
  const search = useCombinedSearch({
    activeWorktreeId: WT,
    worktreePath,
    query,
    setQuery,
    nameMatches,
    nameQuerySkipped,
    namesLoading: false,
    namesError: null,
    onOpenName,
    onShowAllNames: () => undefined,
    initial: start
  })
  mounted.field = search
  useLayoutEffect(() => {
    onCommit?.(search.results.model)
  }, [onCommit, search.results.model])
  return null
}

function field(): ReturnType<typeof useCombinedSearch> {
  if (!mounted.field) {
    throw new Error('field not mounted')
  }
  return mounted.field
}

function rowKeys(): string[] {
  const { model } = field().results
  return Array.from({ length: model.count }, (_, index) => model.getKey(index))
}

function activeKey(): string | undefined {
  const { model, activeIndex } = field().results
  return activeIndex === -1 ? undefined : model.getKey(activeIndex)
}

function stored() {
  return useAppStore.getState().fileSearchStateByWorktree[WT]
}

async function advanceSearchTimers(ms = 300): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms)
  })
}

async function resolveLast(hits = 1): Promise<void> {
  const request = requests.at(-1)
  if (!request) {
    throw new Error('no request')
  }
  await act(async () => request.resolve(resultFor(request.query, hits)))
}

function type(value: string): void {
  act(() => field().field.onQueryChange(value))
}

type Modifiers = Partial<Record<'shiftKey' | 'altKey' | 'metaKey' | 'ctrlKey', boolean>>
function press(name: string, modifiers: Modifiers = {}): boolean {
  let prevented = false
  act(() =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the fields this fake event sets.
    field().field.onKeyDown({
      key: name,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
      ...modifiers,
      nativeEvent: { isComposing: false },
      preventDefault: () => {
        prevented = true
      },
      stopPropagation: () => undefined
    } as unknown as React.KeyboardEvent<HTMLInputElement>)
  )
  return prevented
}

/** Lets a resolved scan run its publish before act flushes the seed's passive effect. */
async function drainMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 12; turn += 1) {
    await Promise.resolve()
  }
}

/** Every results object the store ever held, to prove a stale scan never published. */
function recordStoredResults(): { seen: (SearchResult | null)[]; stop: () => void } {
  const seen: (SearchResult | null)[] = []
  const stop = useAppStore.subscribe((state) => {
    seen.push(state.fileSearchStateByWorktree[WT]?.results ?? null)
  })
  return { seen, stop }
}

describe('seeds invalidate scans admitted before them', () => {
  it('a filters seed clears a stale error before its rerun settles', async () => {
    render(<FieldHost worktreePath={null} />)
    type('cart')
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    expect(rowKeys()).toContain('error:text')
    act(() => useAppStore.getState().showRightSidebarSearch({ includePattern: 'src/**' }))
    expect(stored()?.error).toBeNull()
    expect(rowKeys()).not.toContain('error:text')
  })

  it('a query seed drops the previous query scan still in flight', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    const scanA = requests[0]
    const record = recordStoredResults()
    const staleA = resultFor('cart')
    await act(async () => {
      useAppStore.getState().showRightSidebarSearch({ query: 'cars' })
      scanA.resolve(staleA)
      await drainMicrotasks()
    })
    record.stop()
    expect(record.seen).not.toContain(staleA)
    expect(rowKeys().some((key) => key.includes('/repo/cart.ts'))).toBe(false)
  })

  it('a filters seed drops the scan it replaces', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    const record = recordStoredResults()
    const staleA = resultFor('cart')
    await act(async () => {
      useAppStore.getState().showRightSidebarSearch({ includePattern: 'src/**' })
      requests[0].resolve(staleA)
      await drainMicrotasks()
    })
    record.stop()
    expect(record.seen).not.toContain(staleA)
  })

  it('an identical query seed drops the identical scan in flight', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    const record = recordStoredResults()
    const staleA = resultFor('cart')
    await act(async () => {
      useAppStore.getState().showRightSidebarSearch({ query: 'cart' })
      requests[0].resolve(staleA)
      await drainMicrotasks()
    })
    expect(record.seen).not.toContain(staleA)
    await advanceSearchTimers()
    expect(requests.map((request) => request.query)).toEqual(['cart', 'cart'])
    const fresh = resultFor('cart')
    await act(async () => requests[1].resolve(fresh))
    record.stop()
    expect(stored()?.results).toBe(fresh)
    expect(rowKeys()).toContain('file:/repo/cart.ts')
  })

  it('an identical Find in Folder drops the scan the first one started', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => useAppStore.getState().showRightSidebarSearch({ includePattern: 'src/**' }))
    await advanceSearchTimers()
    expect(requests).toHaveLength(1)
    const record = recordStoredResults()
    const staleB = resultFor('cart')
    await act(async () => {
      useAppStore.getState().showRightSidebarSearch({ includePattern: 'src/**' })
      requests[0].resolve(staleB)
      await drainMicrotasks()
    })
    record.stop()
    expect(record.seen).not.toContain(staleB)
    await advanceSearchTimers()
    expect(requests).toHaveLength(2)
  })

  it('a seed after a consume, reusing its id, still drops the older scan', async () => {
    render(<FieldHost />)
    act(() => useAppStore.getState().showRightSidebarSearch({ query: 'cart' }))
    await advanceSearchTimers()
    await resolveLast()
    expect(stored()?.seedRequestId).toBeUndefined()
    type('carts')
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    const older = requests.at(-1)
    expect(older?.query).toBe('carts')
    const record = recordStoredResults()
    const stale = resultFor('carts')
    await act(async () => {
      useAppStore.getState().showRightSidebarSearch({ query: 'cars' })
      older?.resolve(stale)
      await drainMicrotasks()
    })
    record.stop()
    expect(record.seen).not.toContain(stale)
  })

  it('a debounce armed before a seed never fires into it', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onSearchText())
    const writes: (string | undefined)[] = []
    const stop = useAppStore.subscribe((state) =>
      writes.push(state.fileSearchStateByWorktree[WT]?.query)
    )
    act(() => {
      useAppStore.getState().showRightSidebarSearch({ query: 'cars' })
      // The pre-seed timer fires before the seed effect runs.
      vi.advanceTimersByTime(300)
    })
    expect(requests).toEqual([])
    await advanceSearchTimers()
    stop()
    expect(writes).not.toContain('cart')
    expect(requests.map((request) => request.query)).toEqual(['cars'])
    await resolveLast()
    expect(rowKeys()).toContain('file:/repo/cars.ts')
  })
})

describe('paired search deadline', () => {
  const environment = 'env-search-deadline'

  function routeTo(environmentId: string): void {
    useAppStore.setState({
      repos: [
        {
          id: WT,
          path: '/repo',
          displayName: 'repo',
          badgeColor: '#000',
          addedAt: 0,
          executionHostId: `runtime:${environmentId}`
        }
      ]
    })
    expect(runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), WT)).toBe(environmentId)
  }

  function holdPairedSearches(): string[] {
    const scans: string[] = []
    routeTo(environment)
    Object.assign(window, {
      api: {
        ...window.api,
        runtimeEnvironments: {
          ...window.api?.runtimeEnvironments,
          call: async (args: { method: string }) =>
            createCompatibleRuntimeStatusResponseIfNeeded(args) ?? { ok: true, result: null },
          cancelSubscription: async () => undefined,
          subscribe: async (
            args: { method: string; params?: { query?: string } },
            handlers: { onResponse: (response: unknown) => void }
          ) => {
            if (args.method === 'status.get') {
              queueMicrotask(() => handlers.onResponse(createCompatibleRuntimeStatusResponse()))
            } else if (args.method === 'files.search') {
              scans.push(args.params?.query ?? '')
            }
            return { unsubscribe: () => undefined }
          }
        }
      }
    })
    return scans
  }

  it('never dispatches a debounced scan to an owner retired before the timer fires', async () => {
    const scans = holdPairedSearches()
    render(<FieldHost />)
    type('cart')
    press('Enter', { ctrlKey: true })
    await act(async () => {
      routeTo('env-search-replacement')
      vi.advanceTimersByTime(300)
    })
    expect(scans).toEqual([])
    expect(field().field.loading).toBe(false)
  })

  it('offers a clickable retry and accepts Ctrl+Enter after a paired deadline', async () => {
    const scans = holdPairedSearches()
    render(<FieldHost />)
    type('cart')
    press('Enter', { ctrlKey: true })
    await advanceSearchTimers()
    expect(scans).toEqual(['cart'])
    await advanceSearchTimers(15_000)
    press('Enter', { ctrlKey: true })
    await advanceSearchTimers()
    expect(scans).toEqual(['cart', 'cart'])
    await advanceSearchTimers(15_000)

    const { model, onActivateRow } = field().results
    const keys = rowKeys()
    expect(model.getRow(keys.indexOf('error:text'))).toEqual({
      type: 'error',
      section: 'text',
      message: 'Search timed out',
      muted: true
    })
    const index = keys.indexOf('search-text')
    const retry = model.getRow(index)
    expect(retry?.type).toBe('search-text')
    if (!retry) {
      throw new Error('Missing text retry row')
    }
    act(() => onActivateRow(retry, index))
    await advanceSearchTimers()
    expect(scans).toEqual(['cart', 'cart', 'cart'])
  })

  it('hides a previous owner deadline in the first commit after a same-worktree handoff', async () => {
    const scans = holdPairedSearches()
    const handoffCommits: string[][] = []
    let recording = false
    render(
      <FieldHost
        onCommit={(model) => {
          if (recording) {
            handoffCommits.push(
              Array.from({ length: model.count }, (_, index) => model.getKey(index))
            )
          }
        }}
      />
    )
    type('cart')
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    expect(scans).toEqual(['cart'])
    await advanceSearchTimers(15_000)
    expect(rowKeys()).toContain('error:text')

    recording = true
    act(() => routeTo('env-search-after-handoff'))
    expect(handoffCommits.length).toBeGreaterThan(0)
    expect(handoffCommits.every((keys) => !keys.includes('error:text'))).toBe(true)
    expect(rowKeys()).toContain('search-text')
    expect(scans).toEqual(['cart'])
  })
})

describe('skipped searches are never described as misses', () => {
  it('a name query too large to list shows no No files and no No results', () => {
    render(<FieldHost names="none" nameQuerySkipped />)
    type('c'.repeat(300))
    expect(rowKeys()).not.toContain('empty:files')
    expect(rowKeys()).not.toContain('no-results')
    expect(rowKeys()).toContain('search-text')
  })

  it('a text query too long to search suppresses both retry paths', async () => {
    render(<FieldHost />)
    type('x'.repeat(9000))
    press('Enter', { ctrlKey: true })
    await advanceSearchTimers()
    expect(requests).toEqual([])
    expect(stored()?.error).toEqual({ kind: 'input-limit', message: 'Search text is too long' })
    const keys = rowKeys()
    expect(keys).toContain('error:text')
    expect(keys).not.toContain('search-text')
    expect(keys).not.toContain('empty:text')
    expect(keys).not.toContain('no-results')
    press('Enter', { ctrlKey: true })
    expect(field().field.loading).toBe(false)
    await advanceSearchTimers()
    expect(requests).toEqual([])
  })

  it.each(['include', 'exclude'] as const)(
    'shows the oversized %s pattern in the result notice',
    async (filter) => {
      render(<FieldHost />)
      type('cart')
      const onChange =
        filter === 'include' ? field().filters.onIncludeChange : field().filters.onExcludeChange
      act(() => onChange('x'.repeat(9000)))
      press('Enter', { ctrlKey: true })
      await advanceSearchTimers()
      const { model } = field().results
      const rows = Array.from({ length: model.count }, (_, index) => model.getRow(index))
      expect(rows).toContainEqual({
        type: 'error',
        section: 'text',
        muted: true,
        message:
          filter === 'include' ? 'Include pattern is too long' : 'Exclude pattern is too long'
      })
      expect(requests).toEqual([])
    }
  )

  it('keeps text retry available when the owner route is unavailable', async () => {
    render(<FieldHost worktreePath={null} />)
    type('cart')
    press('Enter', { ctrlKey: true })
    await advanceSearchTimers()
    expect(stored()?.error).toMatchObject({ kind: 'unavailable' })
    expect(rowKeys()).toContain('search-text')
    press('Enter', { ctrlKey: true })
    expect(field().field.loading).toBe(true)
  })
})

describe('text options only apply to requested text', () => {
  it('choosing options before requesting text never scans', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onToggleCaseSensitive())
    await advanceSearchTimers()
    expect(requests).toEqual([])
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    expect(requests.map((request) => request.caseSensitive)).toEqual([true])
  })

  it('turning off the last option also leaves text hidden', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onToggleCaseSensitive())
    await advanceSearchTimers()
    act(() => field().field.onToggleCaseSensitive())
    await advanceSearchTimers()
    expect(requests).toEqual([])
    expect(field().field.loading).toBe(false)
    expect(rowKeys()).toContain('search-text')
  })

  it('with an explicit request, turning off the option reruns instead', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onSearchText())
    act(() => field().field.onToggleCaseSensitive())
    await advanceSearchTimers()
    act(() => field().field.onToggleCaseSensitive())
    await advanceSearchTimers()
    expect(requests.map((request) => request.caseSensitive)).toEqual([true, false])
  })

  it('include edits are text-only and do not submit a search', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().filters.onIncludeChange('src/**'))
    await advanceSearchTimers()
    act(() => field().filters.onIncludeChange(''))
    await advanceSearchTimers()
    expect(requests).toEqual([])
    expect(field().field.loading).toBe(false)
  })
})

describe('explicit activation', () => {
  it('activation admits once while its request is pending, and again after it settles', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => {
      field().field.onSearchText()
      field().field.onSearchText()
    })
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    expect(requests).toHaveLength(1)
    await resolveLast()
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    expect(requests).toHaveLength(2)
  })

  it('Ctrl+Enter during an option rerun does not duplicate it', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onSearchText())
    act(() => field().field.onToggleCaseSensitive())
    await advanceSearchTimers()
    press('Enter', { ctrlKey: true })
    await advanceSearchTimers()
    expect(requests).toHaveLength(1)
    act(() => field().field.onToggleCaseSensitive())
    await advanceSearchTimers()
    expect(requests.map((request) => request.caseSensitive)).toEqual([true, false])
    await resolveLast()
    expect(rowKeys()).toContain('file:/repo/cart.ts')
  })
})

describe('keyboard', () => {
  it('Enter opens the top name; Enter with no names runs Search text', async () => {
    const onOpenName = vi.fn()
    render(<FieldHost onOpenName={onOpenName} />)
    type('cart')
    expect(activeKey()).toBe('name:src/cart/cart.ts')
    press('Enter')
    expect(onOpenName).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ relativePath: 'src/cart/cart.ts' }),
      false
    )
    cleanup()
    render(<FieldHost names="none" />)
    type('zebra')
    expect(activeKey()).toBe('search-text')
    press('Enter')
    await advanceSearchTimers()
    expect(requests.map((request) => request.query)).toEqual(['zebra'])
  })

  it('the text-first highlight never revives after editing away and back', async () => {
    render(<FieldHost />)
    type('cart')
    press('ArrowDown')
    press('ArrowDown')
    press('ArrowDown')
    expect(activeKey()).toBe('search-text')
    press('Enter')
    await advanceSearchTimers()
    await resolveLast()
    expect(activeKey()).toBe('file:/repo/cart.ts')
    type('carx')
    type('cart')
    await advanceSearchTimers()
    expect(requests).toHaveLength(1)
    expect(activeKey()).toBe('name:src/cart/cart.ts')
  })

  it('Ctrl+Enter on a highlighted Search text follows the text results', async () => {
    render(<FieldHost />)
    type('cart')
    press('ArrowDown')
    press('ArrowDown')
    press('ArrowDown')
    press('Enter', { ctrlKey: true })
    await advanceSearchTimers()
    expect(activeKey()).toBe('name:src/cart/cart.ts')
    await resolveLast()
    expect(activeKey()).toBe('file:/repo/cart.ts')
  })

  it('Ctrl+Enter runs text once while a file name is highlighted', async () => {
    render(<FieldHost />)
    type('cart')
    expect(activeKey()).toBe('name:src/cart/cart.ts')
    press('Enter', { metaKey: true })
    await advanceSearchTimers()
    expect(requests).toEqual([])
    press('Enter', { ctrlKey: true })
    await advanceSearchTimers()
    expect(requests.map((request) => request.query)).toEqual(['cart'])
  })

  it('Alt+Enter and Alt+Shift+Enter never run Search text or set intent', async () => {
    render(<FieldHost names="none" />)
    type('zebra')
    press('Enter', { altKey: true })
    press('Enter', { altKey: true, shiftKey: true })
    await advanceSearchTimers()
    expect(requests).toEqual([])
    // An option change reruns only a requested text search, so it exposes intent set without a scan.
    act(() => field().field.onToggleCaseSensitive())
    await advanceSearchTimers()
    expect(requests).toEqual([])
  })

  it('preserves the input context-menu shortcut until a result menu handles it', () => {
    render(<FieldHost names="none" />)
    type('zebra')
    expect(activeKey()).toBe('search-text')
    const option = document.createElement('div')
    option.id = getCombinedSearchOptionId(field().results.activeIndex, field().results.listboxId)
    document.body.append(option)
    const contextMenus = vi.fn()
    option.addEventListener('contextmenu', contextMenus)
    expect(press('F10', { shiftKey: true })).toBe(false)
    expect(press('ContextMenu')).toBe(false)
    option.remove()
    expect(contextMenus).not.toHaveBeenCalled()

    cleanup()
    render(<FieldHost />)
    type('cart')
    expect(activeKey()).toBe('name:src/cart/cart.ts')
    expect(press('ContextMenu')).toBe(false)
    option.id = getCombinedSearchOptionId(field().results.activeIndex, field().results.listboxId)
    option.dataset.slot = 'context-menu-trigger'
    option.addEventListener('contextmenu', (event) => event.preventDefault())
    document.body.append(option)
    expect(press('F10', { shiftKey: true })).toBe(true)
    expect(press('ContextMenu')).toBe(true)
    option.remove()
    expect(contextMenus).toHaveBeenCalledTimes(2)
  })
})

describe('intent lifetime', () => {
  it('every clear ends the request even with an active text option', async () => {
    render(<FieldHost />)
    act(() => field().field.onToggleWholeWord())
    for (const clear of [
      () => press('Escape'),
      () => act(() => field().field.onClear()),
      () => type(''),
      () => act(() => field().clearQuery())
    ]) {
      type('cart')
      act(() => field().field.onSearchText())
      clear()
      type('carts')
      await advanceSearchTimers()
    }
    expect(requests.map((request) => request.query)).toEqual([])
  })

  it('a latched draft with current results does not rescan on remount', async () => {
    const first = render(<FieldHost />)
    type('cart')
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    await resolveLast()
    first.unmount()
    render(<FieldHost />)
    await advanceSearchTimers(1000)
    expect(requests).toHaveLength(1)
    expect(rowKeys()).toContain('file:/repo/cart.ts')
  })

  it('a latched draft whose results belong to another owner rescans once', async () => {
    const first = render(<FieldHost />)
    type('cart')
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    await resolveLast()
    first.unmount()
    render(<FieldHost worktreePath="/elsewhere" />)
    await advanceSearchTimers(1000)
    expect(requests).toHaveLength(2)
  })

  it('every option write clears stored results at once', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    await resolveLast()
    expect(stored()?.results).not.toBeNull()
    for (const write of [
      () => field().field.onToggleRegex(),
      () => field().field.onToggleRegex(),
      () => field().filters.onExcludeChange('dist/**')
    ]) {
      act(write)
      expect(stored()?.results).toBeNull()
      await advanceSearchTimers()
      await resolveLast()
    }
  })

  it('T-ROW-UX1: asked-for text with no hits says No matches, and Search text returns only after intent ends', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    await resolveLast(0)
    expect(rowKeys().slice(-2)).toEqual(['section:text', 'empty:text'])
    expect(rowKeys()).not.toContain('search-text')
    act(() => field().field.onClear())
    type('cart')
    expect(rowKeys()).toContain('search-text')
    act(() => field().field.onToggleCaseSensitive())
    expect(rowKeys()).toContain('search-text')
    act(() => field().field.onSearchText())
    expect(rowKeys()).toContain('text-pending')
    await advanceSearchTimers()
    await resolveLast(0)
    expect(rowKeys()).toContain('empty:text')
    expect(rowKeys()).not.toContain('search-text')
  })

  it('an owner change without remount falls back to Search text and scans nothing', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onSearchText())
    await advanceSearchTimers()
    await resolveLast()
    act(() =>
      useAppStore.setState({
        repos: [
          {
            id: WT,
            path: '/repo',
            displayName: 'repo',
            badgeColor: '#000',
            addedAt: 0,
            executionHostId: 'runtime:env-other'
          }
        ]
      })
    )
    await advanceSearchTimers(1000)
    expect(requests).toHaveLength(1)
    expect(field().field.loading).toBe(false)
    expect(rowKeys()).toContain('search-text')
  })
})
