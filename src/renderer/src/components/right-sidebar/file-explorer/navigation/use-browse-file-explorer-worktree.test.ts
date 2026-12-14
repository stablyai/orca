// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  __resetBrowseFileExplorerWorktreeForTests,
  setBrowseFileExplorerWorktree,
  useBrowseFileExplorerWorktree
} from './use-browse-file-explorer-worktree'

const STORAGE_KEY = 'orca:desktopFileExplorerWorktrees'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function readStoredPicks(): Record<string, unknown> {
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

describe('useBrowseFileExplorerWorktree', () => {
  beforeEach(() => {
    window.localStorage.clear()
    __resetBrowseFileExplorerWorktreeForTests()
  })

  afterEach(() => {
    cleanup()
    __resetBrowseFileExplorerWorktreeForTests()
  })

  it('starts empty and stays undefined for a panel that never switched', () => {
    const { result } = renderHook(() => useBrowseFileExplorerWorktree('wt-1'))
    expect(result.current).toBeUndefined()
  })

  it('remembers a pick per panel worktree and persists it to localStorage', async () => {
    const first = renderHook(() => useBrowseFileExplorerWorktree('wt-1'))
    const second = renderHook(() => useBrowseFileExplorerWorktree('wt-2'))
    act(() => {
      setBrowseFileExplorerWorktree('wt-1', 'wt-other')
    })
    expect(first.result.current).toBe('wt-other')
    expect(second.result.current).toBeUndefined()
    expect(readStoredPicks()['wt-1']).toBe('wt-other')
  })

  it('clears the pick with null and drops the panel entry from storage', () => {
    setBrowseFileExplorerWorktree('wt-1', 'wt-other')
    const { result } = renderHook(() => useBrowseFileExplorerWorktree('wt-1'))
    expect(result.current).toBe('wt-other')
    act(() => {
      setBrowseFileExplorerWorktree('wt-1', null)
    })
    expect(result.current).toBeUndefined()
    expect(readStoredPicks()['wt-1']).toBeUndefined()
  })

  it('reads picks seeded before mount', () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ 'wt-1': 'wt-seeded' }))
    __resetBrowseFileExplorerWorktreeForTests({ 'wt-1': 'wt-seeded' })
    const { result } = renderHook(() => useBrowseFileExplorerWorktree('wt-1'))
    expect(result.current).toBe('wt-seeded')
  })

  it('ignores malformed storage payloads', () => {
    window.localStorage.setItem(STORAGE_KEY, 'not-json')
    __resetBrowseFileExplorerWorktreeForTests()
    const { result } = renderHook(() => useBrowseFileExplorerWorktree('wt-1'))
    expect(result.current).toBeUndefined()
  })
})
