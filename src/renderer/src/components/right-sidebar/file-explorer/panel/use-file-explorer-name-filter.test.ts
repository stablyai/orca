// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type * as CrossPlatformPath from '../../../../../../shared/file-access/cross-platform-path'
import { useFileExplorerNameFilter } from './use-file-explorer-name-filter'

const listing = vi.hoisted(() => {
  const state: { querySkipped: boolean; files: string[] } = { querySkipped: false, files: [] }
  return state
})
vi.mock('@/components/file-actions/quick-open/quick-open-file-list', () => ({
  useRuntimeFileListForWorktree: () => ({
    files: listing.files,
    loading: false,
    loadError: null,
    querySkipped: listing.querySkipped
  })
}))
const normalized = vi.hoisted(() => ({ calls: 0 }))
vi.mock('../../../../../../shared/file-access/cross-platform-path', async (importOriginal) => {
  const actual = await importOriginal<typeof CrossPlatformPath>()
  return {
    ...actual,
    normalizeRelativePath: (...args: Parameters<typeof actual.normalizeRelativePath>) => {
      normalized.calls += 1
      return actual.normalizeRelativePath(...args)
    }
  }
})

function filter(query: string) {
  return renderHook(() =>
    useFileExplorerNameFilter({
      query,
      activeWorktreeId: 'wt-1',
      worktreePath: '/repo',
      displayRootPath: '/repo',
      showDotfiles: true
    })
  ).result.current
}

describe('skipped name queries', () => {
  it('a local query too large to list is skipped, not an empty result', () => {
    listing.querySkipped = false
    listing.files = []
    expect(filter('cart').nameQuerySkipped).toBe(false)
    expect(filter('c'.repeat(3000)).nameQuerySkipped).toBe(true)
  })

  it('a remote host that never listed the query reports it skipped', () => {
    listing.querySkipped = true
    listing.files = []
    const result = filter('c'.repeat(300))
    expect(result.nameQuerySkipped).toBe(true)
    expect(result.nameMatches?.total).toBe(0)
  })
})

describe('typing over one listing', () => {
  it('normalizes the listing once, not on every keystroke', () => {
    listing.querySkipped = false
    listing.files = Array.from({ length: 500 }, (_, index) => `src/cart/cart${index}.ts`)
    normalized.calls = 0
    const hook = renderHook(
      ({ query }: { query: string }) =>
        useFileExplorerNameFilter({
          query,
          activeWorktreeId: 'wt-1',
          worktreePath: '/repo',
          displayRootPath: '/repo',
          showDotfiles: true
        }),
      { initialProps: { query: 'c' } }
    )
    for (const query of ['ca', 'car', 'cart', 'cart4', 'cart42']) {
      hook.rerender({ query })
    }
    expect(hook.result.current.nameMatches?.total).toBe(11)
    expect(normalized.calls).toBe(listing.files.length)
  })
})
