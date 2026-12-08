// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { useAppStore } from '../../index'
import { buildRuntimeSessionPlaceholders } from './workspace-terminal-placeholders'

const HOST = toRuntimeExecutionHostId('wsl:ubuntu')
const KEY = 'repo-p1::/home/dev/p1'

function hostRepo(id: string): Repo {
  return {
    id,
    path: `/home/dev/${id}`,
    displayName: id,
    badgeColor: '#000',
    addedAt: 5,
    connectionId: null,
    executionHostId: HOST
  }
}

describe('runtime session placeholders', () => {
  it('stands in for a project whose host list has not loaded yet', () => {
    const built = buildRuntimeSessionPlaceholders({
      repos: [],
      runtimeHostIdByWorkspaceSessionKey: { [KEY]: HOST },
      worktreesByRepo: {}
    })
    expect(built.repos).toMatchObject([{ id: 'repo-p1', addedAt: 0, executionHostId: HOST }])
    expect(built.staleSessionKeys).toEqual([])
  })

  it('makes no row for a project the host’s known list lacks, and names its binding stale', () => {
    const built = buildRuntimeSessionPlaceholders({
      repos: [hostRepo('other')],
      runtimeHostIdByWorkspaceSessionKey: { [KEY]: HOST },
      worktreesByRepo: {},
      isRepoCatalogKnown: (hostId) => hostId === HOST
    })
    expect(built.repos.map((repo) => repo.id)).toEqual(['other'])
    expect(built.worktreesByRepo).toEqual({})
    expect(built.staleSessionKeys).toEqual([KEY])
  })

  it('still restores the workspace of a project the known list has', () => {
    const built = buildRuntimeSessionPlaceholders({
      repos: [hostRepo('repo-p1')],
      runtimeHostIdByWorkspaceSessionKey: { [KEY]: HOST },
      worktreesByRepo: {},
      isRepoCatalogKnown: () => true
    })
    expect(built.worktreesByRepo['repo-p1']?.map((worktree) => worktree.id)).toEqual([KEY])
    expect(built.staleSessionKeys).toEqual([])
  })
})

describe('session hydration after a WSL host’s saved list is seeded', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const session: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {}
  }

  // The QA ghost: a replaced distro's host no longer has p1, but p1's old session names that host.
  it('brings back no addedAt-0 row for a project the saved list lacks, and drops the binding', async () => {
    vi.stubGlobal('api', {
      ...window.api,
      repos: {
        ...window.api?.repos,
        listHostCatalogSnapshots: async () => ({ 'wsl:ubuntu': { repos: [hostRepo('other')] } })
      }
    })
    useAppStore.setState({ repos: [], worktreesByRepo: {} })
    await useAppStore.getState().seedReposFromHostCatalogSnapshots()
    useAppStore
      .getState()
      .hydrateWorkspaceSession(session, { runtimeHostIdByWorkspaceSessionKey: { [KEY]: HOST } })
    const state = useAppStore.getState()
    expect(state.repos.map((repo) => repo.id)).toEqual(['other'])
    expect(state.restoredRuntimeHostIdByWorkspaceSessionKey).toEqual({})
  })
})
