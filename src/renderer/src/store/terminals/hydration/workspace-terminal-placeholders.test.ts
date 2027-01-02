// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { HostRepoCatalogSeed } from '#shared/execution-host/host-repo-catalog-snapshot'
import { noteLiveRepoCatalogApplied } from '../../repos/saved-host-catalog-rows'
import { replacedDistroGhostState } from '../../repos/replaced-distro-ghost.test-fixture'
import { createTestStore } from '../../testing/app-store-test-fixture'
import { makeTab } from '../testing/terminal-tab.test-fixture'
import type { AppState } from '../../types'
import { withoutUnlistedSessionWorkspaces } from './unlisted-session-workspaces'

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

describe('session hydration while a paired server is offline', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  const PAIRED = toRuntimeExecutionHostId('env-1')
  const REMOVED = 'removed::/srv/app'
  const OPEN = 'readded::/srv/app'

  async function hydrateOffline(snapshots: Record<string, HostRepoCatalogSeed>) {
    vi.stubGlobal('api', {
      ...window.api,
      repos: { ...window.api?.repos, listHostCatalogSnapshots: async () => snapshots }
    })
    const store = createTestStore()
    store.setState({ repos: [], worktreesByRepo: {} })
    await store.getState().seedReposFromHostCatalogSnapshots()
    store.getState().hydrateWorkspaceSession(
      {
        activeRepoId: null,
        activeWorktreeId: null,
        activeTabId: null,
        tabsByWorktree: { [REMOVED]: [makeTab({ id: 'tab-1', worktreeId: REMOVED })] },
        activeTabTypeByWorktree: { [REMOVED]: 'terminal', [OPEN]: 'terminal' },
        terminalLayoutsByTabId: {}
      },
      { runtimeHostIdByWorkspaceSessionKey: { [REMOVED]: PAIRED, [OPEN]: PAIRED } }
    )
    return store.getState()
  }

  function sidebarRepoIds(state: AppState): string[] {
    return withoutUnlistedSessionWorkspaces(Object.values(state.worktreesByRepo).flat(), (repoId) =>
      state.repos.filter((repo) => repo.id === repoId)
    ).map((worktree) => worktree.repoId)
  }

  it('shows no card for a project the server’s last list lacked, and keeps its tabs', async () => {
    const listed = [hostRepo('readded'), hostRepo('never-opened')]
    const state = await hydrateOffline({ 'env-1': { repos: listed, openWorkspacesOnly: true } })
    expect(state.repos.map((repo) => repo.id)).toEqual(['readded'])
    expect(sidebarRepoIds(state)).toEqual(['readded'])
    expect(state.tabsByWorktree[REMOVED]?.map((tab) => tab.id)).toEqual(['tab-1'])
    expect(state.restoredRuntimeHostIdByWorkspaceSessionKey[REMOVED]).toBe(PAIRED)
  })

  it('shows every open workspace of a server whose list was never saved', async () => {
    expect(sidebarRepoIds(await hydrateOffline({}))).toEqual(['removed', 'readded'])
  })

  it('preserves nested sidebar project groups for open workspaces while a paired server is offline', async () => {
    const group = (
      id: string,
      name: string,
      parentGroupId: string | null = null,
      isCollapsed = false
    ): ProjectGroup => ({
      id,
      name,
      parentPath: `/srv/${name}`,
      parentGroupId,
      createdFrom: 'folder-scan',
      tabOrder: 0,
      isCollapsed,
      color: null,
      createdAt: 1,
      updatedAt: 1
    })
    const listed: Repo[] = [
      {
        ...hostRepo('readded'),
        displayName: 'Remote App',
        badgeColor: '#3b82f6',
        projectGroupId: 'grp-sub',
        projectGroupOrder: 3,
        hiddenAt: 1700000000000
      },
      {
        ...hostRepo('never-opened'),
        projectGroupId: 'grp-unused'
      }
    ]
    const state = await hydrateOffline({
      'env-1': {
        repos: listed,
        projectGroups: [
          group('grp-root', 'remote-mac', null, true),
          group('grp-sub', 'subgroup-a', 'grp-root', false),
          group('grp-unused', 'unused-group', 'grp-root', false)
        ],
        openWorkspacesOnly: true
      }
    })
    expect(state.repos).toEqual([
      expect.objectContaining({
        id: 'readded',
        displayName: 'Remote App',
        badgeColor: '#3b82f6',
        projectGroupId: 'grp-sub',
        projectGroupOrder: 3,
        hiddenAt: 1700000000000,
        executionHostId: PAIRED
      })
    ])
    expect(sidebarRepoIds(state)).toEqual(['readded'])
    expect(state.tabsByWorktree[REMOVED]?.map((tab) => tab.id)).toEqual(['tab-1'])
    expect(
      state.projectGroups.map(
        ({ id, parentGroupId, parentPath, isCollapsed, executionHostId }) => ({
          id,
          parentGroupId,
          parentPath,
          isCollapsed,
          executionHostId
        })
      )
    ).toEqual([
      {
        id: 'grp-root',
        parentGroupId: null,
        parentPath: null,
        isCollapsed: true,
        executionHostId: PAIRED
      },
      {
        id: 'grp-sub',
        parentGroupId: 'grp-root',
        parentPath: null,
        isCollapsed: false,
        executionHostId: PAIRED
      }
    ])
  })

  it('lends a project no saved data when two SSH registrations on the server share its id', async () => {
    const twin = (connectionId: string): Repo => ({
      ...hostRepo('readded'),
      displayName: connectionId,
      connectionId,
      projectGroupId: `grp-${connectionId}`
    })
    const state = await hydrateOffline({
      'env-1': { repos: [twin('box-a'), twin('box-b')], openWorkspacesOnly: true }
    })
    expect(state.repos.map((repo) => [repo.displayName, repo.projectGroupId])).toEqual([
      ['app', undefined]
    ])
  })
})
