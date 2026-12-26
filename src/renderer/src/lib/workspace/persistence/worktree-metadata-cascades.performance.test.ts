// Guards #52360: metadata-only worktreesByRepo/agent-status ticks re-sorted the sidebar and reserialized every workspace session.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { createSessionWriteSubscriber } from './session-write-subscriber'
import {
  collectDirtyMobileSessionWorkspaces,
  type MobileSessionPublicationSources
} from '@/runtime/sync-runtime-graph/mobile-session-dirty-workspaces'
import {
  excludeCrossPlacedEditorFiles,
  getOpenFileIndexes
} from '@/runtime/sync-runtime-graph/mobile-session-inputs'
import type { AppState } from '@/store/types'

// Perf contract: live profile showed Set churn on agentStatusEpoch ticks and full 4,133-workspace
// session/mobile-graph/sort-order cascades on metadata-only worktreesByRepo updates.

const FLEET_SIZE = 500
const TARGET_INDEX = 7
const SHARED_THEME = { mode: 'dark' as const, theme: { background: '#000', foreground: '#fff' } }
const EMPTY_DRAFTS = new Map<string, string>()
const EMPTY_AMBIGUOUS = new Set<string>()

function makePublicationSources(state: AppState): MobileSessionPublicationSources {
  return {
    state,
    publication: {
      browserTabsByWorktree: state.browserTabsByWorktree ?? {},
      openFileIndexes: excludeCrossPlacedEditorFiles(
        getOpenFileIndexes(state.openFiles),
        state.unifiedTabsByWorktree
      ),
      editorDraftVersionByFileId: EMPTY_DRAFTS,
      generatedTitlesEnabled: false,
      terminalTheme: SHARED_THEME
    },
    ambiguousTerminalTabIds: EMPTY_AMBIGUOUS
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('renderer activity Set reuse and worktreesByRepo cascade contracts', () => {
  it('skips session rebuild and mobile-dirty full scan on metadata-only worktreesByRepo updates, but fires on ownership changes', () => {
    vi.useFakeTimers()
    const worktrees = Array.from({ length: FLEET_SIZE }, (_, i) =>
      makeWorktree({
        id: `${TEST_REPO.id}::/wt-${i}`,
        repoId: TEST_REPO.id,
        path: `/wt-${i}`,
        branch: 'refs/heads/main',
        head: 'aaaa0000'
      })
    )
    const store = createTestStore()
    seedStore(store, {
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: worktrees },
      workspaceSessionReady: true,
      hydrationSucceeded: true
    })
    const persist = vi.fn()
    const unsubscribe = createSessionWriteSubscriber({ store, persist, debounceMs: 150 })

    try {
      vi.advanceTimersByTime(200)
      expect(persist).toHaveBeenCalledTimes(1)
      persist.mockClear()

      const beforeSources = makePublicationSources(store.getState())
      const updatedWorktrees = worktrees.map((wt, index) =>
        index === TARGET_INDEX
          ? { ...wt, head: 'bbbb1111', branch: 'refs/heads/feat', isDirty: true }
          : wt
      )
      store.setState({ worktreesByRepo: { [TEST_REPO.id]: updatedWorktrees } })
      vi.advanceTimersByTime(500)
      expect(persist).toHaveBeenCalledTimes(0)
      expect(
        collectDirtyMobileSessionWorkspaces(beforeSources, makePublicationSources(store.getState()))
      ).not.toBe('all')

      const afterMetadataSources = makePublicationSources(store.getState())
      store.setState({ repos: [{ ...TEST_REPO, displayName: 'Renamed Display Only' }] })
      vi.advanceTimersByTime(500)
      expect(persist).toHaveBeenCalledTimes(0)

      const hostChangedWorktrees = updatedWorktrees.map((wt, index) =>
        index === TARGET_INDEX ? { ...wt, hostId: 'runtime:env-2' as const } : wt
      )
      store.setState({ worktreesByRepo: { [TEST_REPO.id]: hostChangedWorktrees } })
      vi.advanceTimersByTime(200)
      expect(persist).toHaveBeenCalledTimes(1)
      expect(
        collectDirtyMobileSessionWorkspaces(
          afterMetadataSources,
          makePublicationSources(store.getState())
        )
      ).toBe('all')

      persist.mockClear()
      store.setState({
        worktreesByRepo: {
          [TEST_REPO.id]: [
            ...hostChangedWorktrees,
            makeWorktree({ id: `${TEST_REPO.id}::/wt-new`, repoId: TEST_REPO.id, path: '/wt-new' })
          ]
        }
      })
      vi.advanceTimersByTime(200)
      expect(persist).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
    }
  })
})
