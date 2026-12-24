// @vitest-environment happy-dom
// Perf contract for #57195: typing in Files search prepares each listed path once per listing,
// not once per keystroke. Normalizing, lowercasing and composing (NFC) are counted on listed paths
// only, with dotfiles shown so the per-hit dotfile check stays out of the count.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as CrossPlatformPath from '../../../../../../shared/file-access/cross-platform-path'

const normalized = vi.hoisted(() => {
  const state: { listed: Set<string>; calls: number } = { listed: new Set(), calls: 0 }
  return state
})
vi.mock('../../../../../../shared/file-access/cross-platform-path', async (importOriginal) => {
  const actual = await importOriginal<typeof CrossPlatformPath>()
  return {
    ...actual,
    normalizeRelativePath: (...args: Parameters<typeof actual.normalizeRelativePath>) => {
      if (normalized.listed.has(args[0])) {
        normalized.calls += 1
      }
      return actual.normalizeRelativePath(...args)
    }
  }
})

import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useFileExplorerNameFilter } from './use-file-explorer-name-filter'

const WORKTREE_ID = 'R1::/repo'
const ASCII_PATHS = Array.from({ length: 300 }, (_, index) => `src/module${index}/file${index}.ts`)
// Decomposed (NFD) names, as macOS can store them, so composing has listed paths to work on.
const DECOMPOSED_PATHS = Array.from(
  { length: 100 },
  (_, index) => `notes/day${index}/café-${index}.md`
)
const LISTED = [...ASCII_PATHS, ...DECOMPOSED_PATHS]
const initial = useAppStore.getState()
let listCalls = 0

beforeEach(() => {
  listCalls = 0
  normalized.listed = new Set(LISTED)
  normalized.calls = 0
  Object.assign(window, {
    api: {
      ...window.api,
      fs: {
        ...window.api?.fs,
        listFiles: async () => {
          listCalls += 1
          return LISTED
        },
        cancelListFiles: async () => undefined
      }
    }
  })
  useAppStore.setState({
    repos: [{ id: 'R1', path: '/repo', displayName: 'repo', badgeColor: '#000', addedAt: 0 }],
    worktreesByRepo: { R1: [makeWorktree({ id: WORKTREE_ID, repoId: 'R1', path: '/repo' })] },
    activeWorktreeId: WORKTREE_ID
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAppStore.setState(initial, true)
})

type CallCounter = { calls: number }

function countLowercasing(receivers: ReadonlySet<string>): CallCounter {
  const counter = { calls: 0 }
  const toLowerCase = String.prototype.toLowerCase
  vi.spyOn(String.prototype, 'toLowerCase').mockImplementation(function (this: string) {
    if (receivers.has(String(this))) {
      counter.calls += 1
    }
    return toLowerCase.call(this)
  })
  return counter
}

function countComposing(receivers: ReadonlySet<string>): CallCounter {
  const counter = { calls: 0 }
  const normalize = String.prototype.normalize
  vi.spyOn(String.prototype, 'normalize').mockImplementation(function (
    this: string,
    form?: string
  ) {
    if (receivers.has(String(this))) {
      counter.calls += 1
    }
    return normalize.call(this, form)
  })
  return counter
}

describe('Files name search while typing', () => {
  it('prepares each listed path once for a whole non-ASCII query', async () => {
    const lowered = new Set(LISTED.map((path) => path.toLowerCase()))
    const lowercased = countLowercasing(normalized.listed)
    const composed = countComposing(lowered)
    const hook = renderHook(
      ({ query }: { query: string }) =>
        useFileExplorerNameFilter({
          query,
          activeWorktreeId: WORKTREE_ID,
          worktreePath: '/repo',
          displayRootPath: '/repo',
          showDotfiles: true
        }),
      { initialProps: { query: 'c' } }
    )
    await act(async () => {})
    for (const query of ['ca', 'caf', 'café', 'café-', 'café-4', 'café-42']) {
      hook.rerender({ query })
      await act(async () => {})
    }

    expect(hook.result.current.nameMatches?.total).toBe(1)
    expect(listCalls).toBe(1)
    expect({
      normalized: normalized.calls,
      lowercased: lowercased.calls,
      composed: composed.calls
    }).toEqual({ normalized: 400, lowercased: 400, composed: 100 })
  })
})
