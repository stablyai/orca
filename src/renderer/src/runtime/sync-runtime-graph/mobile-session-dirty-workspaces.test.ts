import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LAYOUT_CACHE_ORACLE_ENV } from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  collectDirtyMobileSessionWorkspaces,
  type MobileSessionPublicationSources
} from './mobile-session-dirty-workspaces'
import { excludeCrossPlacedEditorFiles, getOpenFileIndexes } from './mobile-session-inputs'
import type { AppState } from '@/store/types'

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

beforeEach(() => {
  vi.stubEnv(LAYOUT_CACHE_ORACLE_ENV, '1')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('collectDirtyMobileSessionWorkspaces repo ownership checks', () => {
  it('does not force all on Repo.displayName-only updates, but returns all on repo add, remove, or host changes', () => {
    const store = createTestStore()
    const repo2 = {
      ...TEST_REPO,
      id: 'repo2',
      path: '/repo2',
      displayName: 'Repo 2'
    }
    const wt1 = makeWorktree({ id: `${TEST_REPO.id}::/wt-1`, repoId: TEST_REPO.id, path: '/wt-1' })
    seedStore(store, {
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [wt1] }
    })

    const initial = makePublicationSources(store.getState())

    store.setState({ repos: [{ ...TEST_REPO, displayName: 'Renamed Display Only' }] })
    const afterDisplayRename = makePublicationSources(store.getState())
    const dirtyOnRename = collectDirtyMobileSessionWorkspaces(initial, afterDisplayRename)
    expect(dirtyOnRename).not.toBe('all')
    if (dirtyOnRename !== 'all') {
      expect(dirtyOnRename.size).toBe(0)
    }

    store.setState({ repos: [{ ...TEST_REPO, displayName: 'Renamed Display Only' }, repo2] })
    const afterAdd = makePublicationSources(store.getState())
    expect(collectDirtyMobileSessionWorkspaces(afterDisplayRename, afterAdd)).toBe('all')

    store.setState({ repos: [{ ...TEST_REPO, displayName: 'Renamed Display Only' }] })
    const afterRemove = makePublicationSources(store.getState())
    expect(collectDirtyMobileSessionWorkspaces(afterAdd, afterRemove)).toBe('all')

    store.setState({
      repos: [
        {
          ...TEST_REPO,
          displayName: 'Renamed Display Only',
          executionHostId: 'runtime:env-2'
        }
      ]
    })
    const afterExecutionHostChange = makePublicationSources(store.getState())
    expect(collectDirtyMobileSessionWorkspaces(afterRemove, afterExecutionHostChange)).toBe('all')

    store.setState({
      repos: [
        {
          ...TEST_REPO,
          displayName: 'Renamed Display Only',
          executionHostId: 'runtime:env-2',
          connectionId: 'ssh-1'
        }
      ]
    })
    const afterConnectionChange = makePublicationSources(store.getState())
    expect(
      collectDirtyMobileSessionWorkspaces(afterExecutionHostChange, afterConnectionChange)
    ).toBe('all')
  })
})
