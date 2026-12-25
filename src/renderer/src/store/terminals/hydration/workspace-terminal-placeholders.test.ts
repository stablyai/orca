// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { noteLiveRepoCatalogApplied } from '../../repos/saved-host-catalog-rows'
import { replacedDistroGhostState } from '../../repos/replaced-distro-ghost.test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { makeTab } from '../testing/terminal-tab.test-fixture'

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

describe('session hydration once a WSL host’s project list is known', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const session: WorkspaceSessionState = {
    activeRepoId: 'repo-p1',
    activeWorktreeId: KEY,
    activeTabId: 'tab-1',
    tabsByWorktree: { [KEY]: [makeTab({ id: 'tab-1', worktreeId: KEY })] },
    terminalLayoutsByTabId: {}
  }

  async function hydrateAfterSeed(savedRepos: Repo[], live = false, ghost = false) {
    vi.stubGlobal('api', {
      ...window.api,
      repos: {
        ...window.api?.repos,
        listHostCatalogSnapshots: async () => ({ 'wsl:ubuntu': { repos: savedRepos } })
      }
    })
    const store = createTestStore()
    store.setState({ repos: [], worktreesByRepo: {}, ...(ghost ? replacedDistroGhostState() : {}) })
    await store.getState().seedReposFromHostCatalogSnapshots()
    if (live) {
      noteLiveRepoCatalogApplied(store.getState, HOST)
    }
    store
      .getState()
      .hydrateWorkspaceSession(session, { runtimeHostIdByWorkspaceSessionKey: { [KEY]: HOST } })
    return store.getState()
  }

  function expectWorkspaceKept(state: Awaited<ReturnType<typeof hydrateAfterSeed>>): void {
    expect(state.repos.some((repo) => repo.addedAt === 0)).toBe(false)
    expect(state.tabsByWorktree[KEY]?.map((tab) => tab.id)).toEqual(['tab-1'])
    expect(state.activeWorktreeId).toBe(KEY)
    expect(state.restoredRuntimeHostIdByWorkspaceSessionKey).toEqual({ [KEY]: HOST })
  }

  // A saved list can be stale, so it hides the ghost row but keeps everything the user had open.
  it('keeps tabs, the active workspace and the binding when the saved list lacks the project', async () => {
    expectWorkspaceKept(await hydrateAfterSeed([hostRepo('other')]))
  })

  // Any other absence may be an unready or filtered list, so it only hides the workspace.
  it('keeps them when the live list lacks a project the move journal does not name', async () => {
    expectWorkspaceKept(await hydrateAfterSeed([hostRepo('other')], true))
  })

  // Tabs stay and age out, as for any dropped project.
  it('drops only the replaced distro’s row and binding when a live list already lacks it', async () => {
    const state = await hydrateAfterSeed([hostRepo('other')], true, true)
    expect(state.repos.map((repo) => repo.id)).toEqual(['other'])
    expect(state.worktreesByRepo['repo-p1'] ?? []).toEqual([])
    expect(state.tabsByWorktree[KEY]?.map((tab) => tab.id)).toEqual(['tab-1'])
    expect(state.restoredRuntimeHostIdByWorkspaceSessionKey).toEqual({})
  })
})
