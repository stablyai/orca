// @vitest-environment happy-dom
// Perf contract: since #49637 combined name and text search in one field, a filename lookup must not
// scan file contents. Only explicit content intent (Search text, Ctrl+Enter, Find, a search seed,
// Find in Folder, or a text option) may start a text scan. Counted where a scan leaves the renderer:
// `fs.search` for a local workspace, the `files.search` request for a paired one.
import { act, cleanup, render } from '@testing-library/react'
import type React from 'react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  createCompatibleRuntimeStatusResponse,
  createCompatibleRuntimeStatusResponseIfNeeded
} from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import { findNameMatches, prepareNameMatchCandidates } from './name-match-results'
import { getInitialSearchDraft } from './use-search-draft-lifecycle'
import { useCombinedSearch } from './useCombinedSearch'

type Backend = 'local' | 'paired'
const initial = useAppStore.getState()
const REPO_ID = 'repo-perf'
const WORKTREE_ID = `${REPO_ID}::/repo`
const ENVIRONMENT_ID = 'env-perf'
const EMPTY: SearchResult = { files: [], totalMatches: 0, truncated: false }
const NAME_CANDIDATES = prepareNameMatchCandidates(
  ['src/main/ripgrep/bundled-ripgrep-text-search.ts', 'src/cart/cart.ts'],
  '/repo'
)

/** Queries that reached the transport, in order. */
const scans: string[] = []
/** Local `fs.search` calls made for a paired workspace, which must stay empty. */
const localScansWhilePaired: string[] = []
const held: { query: string; resolve: () => void }[] = []
let holdScans = false

function respond(query: string, deliver: () => void): void {
  scans.push(query)
  if (holdScans) {
    held.push({ query, resolve: deliver })
  } else {
    queueMicrotask(deliver)
  }
}

function installLocal(): void {
  Object.assign(window, {
    api: {
      ...window.api,
      fs: {
        search: (options: { query: string }) =>
          new Promise<SearchResult>((resolve) => respond(options.query, () => resolve(EMPTY))),
        cancelSearch: async () => undefined
      }
    }
  })
}

function installPaired(): void {
  useAppStore.setState({
    repos: [
      {
        id: REPO_ID,
        path: '/repo',
        displayName: 'repo',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: `runtime:${ENVIRONMENT_ID}`
      }
    ]
  })
  Object.assign(window, {
    api: {
      ...window.api,
      fs: {
        search: (options: { query: string }) => {
          localScansWhilePaired.push(options.query)
          return Promise.reject(new Error('a paired workspace must not search locally'))
        },
        cancelSearch: async () => undefined
      },
      runtimeEnvironments: {
        ...window.api?.runtimeEnvironments,
        call: async (args: { method: string; params?: { query?: string } }) => {
          if (args.method === 'files.search') {
            scans.push(args.params?.query ?? '')
            return { ok: true, result: EMPTY }
          }
          return createCompatibleRuntimeStatusResponseIfNeeded(args) ?? { ok: true, result: null }
        },
        cancelSubscription: async () => undefined,
        subscribe: async (
          args: { method: string; params?: { query?: string } },
          handlers: { onResponse: (response: unknown) => void }
        ) => {
          if (args.method === 'status.get') {
            queueMicrotask(() => handlers.onResponse(createCompatibleRuntimeStatusResponse()))
          } else if (args.method === 'files.search') {
            respond(args.params?.query ?? '', () =>
              handlers.onResponse({
                id: 'files.search',
                ok: true,
                result: EMPTY,
                _meta: { runtimeId: 'remote-runtime' }
              })
            )
          }
          return { unsubscribe: () => undefined }
        }
      }
    }
  })
}

const mounted: { field: ReturnType<typeof useCombinedSearch> | null } = { field: null }

function FieldHost(): null {
  const [start] = useState(() => getInitialSearchDraft(WORKTREE_ID))
  const [query, setQuery] = useState(start.text)
  const nameMatches = query.trim()
    ? findNameMatches({
        candidates: NAME_CANDIDATES,
        query,
        worktreePath: '/repo',
        displayRootPath: '/repo',
        showDotfiles: true,
        limit: 5
      })
    : null
  mounted.field = useCombinedSearch({
    activeWorktreeId: WORKTREE_ID,
    worktreePath: '/repo',
    query,
    setQuery,
    nameMatches,
    namesLoading: false,
    namesError: null,
    onOpenName: () => undefined,
    onShowAllNames: () => undefined,
    confirm: vi.fn(async () => true),
    initial: start
  })
  return null
}

function field(): ReturnType<typeof useCombinedSearch> {
  if (!mounted.field) {
    throw new Error('field not mounted')
  }
  return mounted.field
}

/** Lets fake time pass, then drains the promise chains a scan crosses before it leaves. */
async function wait(ms = 1000): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms)
  })
  for (let turn = 0; turn < 12; turn += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

function type(query: string): void {
  act(() => field().field.onQueryChange(query))
}

function keyDown(key: string, modifiers: Partial<Record<'ctrlKey' | 'altKey', boolean>> = {}) {
  act(() =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the fields this fake event sets.
    field().field.onKeyDown({
      key,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
      ...modifiers,
      nativeEvent: { isComposing: false },
      preventDefault: () => undefined,
      stopPropagation: () => undefined
    } as unknown as React.KeyboardEvent<HTMLInputElement>)
  )
}

function activateSearchTextRow(): void {
  const { model, onActivateRow } = field().results
  for (let index = 0; index < model.count; index += 1) {
    const row = model.getRow(index)
    if (row?.type === 'search-text') {
      act(() => onActivateRow(row, index))
      return
    }
  }
  throw new Error('no Search text row')
}

describe.each<Backend>(['local', 'paired'])('combined search text scans (%s)', (backend) => {
  beforeEach(() => {
    vi.useFakeTimers()
    scans.length = 0
    localScansWhilePaired.length = 0
    held.length = 0
    holdScans = false
    useAppStore.setState({ activeWorktreeId: WORKTREE_ID })
    if (backend === 'local') {
      installLocal()
    } else {
      installPaired()
      expect(runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), WORKTREE_ID)).toBe(
        ENVIRONMENT_ID
      )
    }
  })

  afterEach(() => {
    cleanup()
    mounted.field = null
    vi.useRealTimers()
    useAppStore.setState(initial, true)
    // A paired workspace scans only through its host; a local attempt would hide in a rejection.
    expect(localScansWhilePaired).toEqual([])
  })

  it('P-1: a paused file-name lookup with name hits never scans file contents', async () => {
    render(<FieldHost />)
    for (const query of ['b', 'bu', 'bun', 'bund', 'bundl', 'bundle']) {
      type(query)
      await act(async () => {
        vi.advanceTimersByTime(80)
      })
    }
    await wait()
    expect(scans).toEqual([])
  })

  it('P-2: refining a file name across three pauses scans nothing', async () => {
    render(<FieldHost />)
    for (const query of ['bun', 'bundl', 'bundled']) {
      type(query)
      await wait()
    }
    expect(scans).toEqual([])
  })

  it('P-3: a restored draft without text intent never rescans on remount', async () => {
    const first = render(<FieldHost />)
    type('cart')
    // Unmounted before the pause ends, so no scan settles before the field returns.
    first.unmount()
    render(<FieldHost />)
    expect(field().field.query).toBe('cart')
    await wait()
    expect(scans).toEqual([])
    const { model } = field().results
    const keys = Array.from({ length: model.count }, (_, index) => model.getKey(index))
    expect(keys).toContain('search-text')
    expect(field().field.loading).toBe(false)
  })

  it('P-4: the Search text row scans once', async () => {
    render(<FieldHost />)
    type('cart')
    await wait()
    activateSearchTextRow()
    await wait()
    expect(scans).toEqual(['cart'])
  })

  it('P-5: Ctrl+Enter scans once', async () => {
    render(<FieldHost />)
    type('cart')
    keyDown('Enter', { ctrlKey: true })
    await wait()
    expect(scans).toEqual(['cart'])
  })

  it('P-6: a search seed scans once', async () => {
    render(<FieldHost />)
    act(() => useAppStore.getState().showRightSidebarSearch({ query: 'cart' }))
    await wait()
    expect(scans).toEqual(['cart'])
  })

  it('P-7: Find in Folder over a live, unscanned draft scans once', async () => {
    render(<FieldHost />)
    type('cart')
    await wait()
    expect(scans).toEqual([])
    act(() => useAppStore.getState().showRightSidebarSearch({ includePattern: 'src/**' }))
    await wait()
    expect(scans).toEqual(['cart'])
  })

  it('P-8: options only rerun a requested text search', async () => {
    render(<FieldHost />)
    type('cart')
    act(() => field().field.onToggleCaseSensitive())
    await wait()
    expect(scans).toEqual([])
    activateSearchTextRow()
    await wait()
    act(() => field().field.onToggleCaseSensitive())
    await wait()
    expect(scans).toEqual(['cart', 'cart'])
  })

  it('P-9: Find over a live draft scans once, and again only once it has no results', async () => {
    render(<FieldHost />)
    type('cart')
    await wait()
    act(() => useAppStore.getState().showRightSidebarSearch())
    await wait()
    expect(scans).toEqual(['cart'])
    act(() => useAppStore.getState().showRightSidebarSearch())
    await wait()
    expect(scans).toEqual(['cart'])
  })

  it('P-9b: Find on an empty field, then typing, never scans', async () => {
    render(<FieldHost />)
    act(() => useAppStore.getState().showRightSidebarSearch())
    type('bundled')
    await wait()
    expect(scans).toEqual([])
  })

  it('P-10: refining after a scan starts none, and a double activation starts one', async () => {
    render(<FieldHost />)
    type('car')
    keyDown('Enter', { ctrlKey: true })
    await wait()
    for (const query of ['cart', 'carts', 'cartsx']) {
      type(query)
      await wait()
    }
    expect(scans).toEqual(['car'])
    holdScans = true
    type('cartz')
    act(() => {
      field().field.onSearchText()
      field().field.onSearchText()
    })
    await wait()
    act(() => field().field.onSearchText())
    await wait()
    expect(scans).toEqual(['car', 'cartz'])
  })
})
