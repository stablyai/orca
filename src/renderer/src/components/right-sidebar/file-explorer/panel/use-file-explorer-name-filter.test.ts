// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useFileExplorerNameFilter } from './use-file-explorer-name-filter'

const listing = vi.hoisted(() => ({ querySkipped: false }))
vi.mock('@/components/file-actions/quick-open/quick-open-file-list', () => ({
  useRuntimeFileListForWorktree: () => ({
    files: [],
    loading: false,
    loadError: null,
    querySkipped: listing.querySkipped
  })
}))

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
  it('T-SKIP-2: a local query too large to list is skipped, not an empty result', () => {
    listing.querySkipped = false
    expect(filter('cart').nameQuerySkipped).toBe(false)
    expect(filter('c'.repeat(3000)).nameQuerySkipped).toBe(true)
  })

  it('T-SKIP-1: a remote host that never listed the query reports it skipped', () => {
    listing.querySkipped = true
    const result = filter('c'.repeat(300))
    expect(result.nameQuerySkipped).toBe(true)
    expect(result.nameMatches?.total).toBe(0)
  })
})
