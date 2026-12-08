// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { NO_HIDDEN_PROJECTS } from '../../../../shared/project/catalog/hidden-projects'
import type { Repo } from '../../../../shared/repository/repo-types'
import { EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT } from '../../../../shared/workspace-view/workspace-creator-visibility'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { computeVisibleWorktrees } from '@/components/sidebar/worktree-list/listing/compute-visible-worktrees'
import { replacedDistroGhostState } from './replaced-distro-ghost.test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createTestStore } from '../testing/app-store-test-fixture'
import { makeTab } from '../terminals/testing/terminal-tab.test-fixture'
import type { AppState } from '../types'
import type * as CatalogMerge from './repo-catalog-merge'
import type * as VisibilitySettings from '../slices/settings/worktree-visibility-owner-settings'

const HOST = toRuntimeExecutionHostId('wsl:ubuntu')
const KEY = 'repo-p1::/home/dev/p1'
const live = vi.hoisted((): { repos: Repo[] } => ({ repos: [] }))

vi.mock('./repo-catalog-merge', async (importOriginal) => ({
  ...(await importOriginal<typeof CatalogMerge>()),
  fetchRepoCatalogForTarget: async (_target: unknown, reposAtRequest: readonly Repo[]) => ({
    repos: live.repos,
    projectHostSetupCompatibility: { projects: [], setups: [] },
    hostId: HOST,
    reposAtRequest
  })
}))
vi.mock('../slices/settings/worktree-visibility-owner-settings', async (importOriginal) => ({
  ...(await importOriginal<typeof VisibilitySettings>()),
  readRuntimeWorktreeVisibilitySnapshot: async () => ({
    defaults: undefined,
    sourceDefaultsSupported: false
  })
}))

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

const session: WorkspaceSessionState = {
  activeRepoId: 'repo-p1',
  activeWorktreeId: KEY,
  activeTabId: 'tab-1',
  tabsByWorktree: { [KEY]: [makeTab({ id: 'tab-1', worktreeId: KEY })] },
  terminalLayoutsByTabId: {}
}

/** A move seeds the host's saved list and reloads at once, before the project reaches that list. */
async function hydrateOnStaleSavedList(extra: Partial<AppState> = replacedDistroGhostState()) {
  vi.stubGlobal('api', {
    ...window.api,
    repos: {
      ...window.api?.repos,
      listHostCatalogSnapshots: async () => ({ 'wsl:ubuntu': { repos: [hostRepo('other')] } })
    }
  })
  const store = createTestStore()
  store.setState({ repos: [], worktreesByRepo: {}, ...extra })
  await store.getState().seedReposFromHostCatalogSnapshots()
  store
    .getState()
    .hydrateWorkspaceSession(session, { runtimeHostIdByWorkspaceSessionKey: { [KEY]: HOST } })
  return store
}

function sidebarRowIds(state: AppState): string[] {
  return computeVisibleWorktrees(state.worktreesByRepo, [], {
    filterRepoIds: [],
    showSleepingWorkspaces: true,
    tabsByWorktree: null,
    ptyIdsByTabId: null,
    worktreeIdsWithLiveAgent: new Set(),
    hideDefaultBranchWorkspace: false,
    hideAutomationGeneratedWorkspaces: false,
    hideCliCreatedWorkspaces: false,
    hideDetachedHeadWorkspaces: false,
    hideWorkspacesFromOtherDevices: false,
    pairedDeviceIdsByEnvironment: EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    repoMap: new Map(state.repos.map((repo) => [repo.id, repo])),
    hiddenProjects: NO_HIDDEN_PROJECTS,
    workspaceHostScope: 'all',
    defaultHostId: HOST,
    worktreeLineageById: {}
  }).map((worktree) => worktree.id)
}

describe('a WSL host’s live project list after hydration on its saved list', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  async function afterLiveList(repos: Repo[], extra?: Partial<AppState>) {
    const store = await hydrateOnStaleSavedList(extra)
    live.repos = repos
    await store.getState().fetchRuntimeEnvironmentRepos('wsl:ubuntu')
    return store.getState()
  }

  function expectWorkspaceKept(state: AppState): void {
    expect(state.worktreesByRepo['repo-p1']?.map((row) => row.id)).toEqual([KEY])
    expect(state.tabsByWorktree[KEY]?.map((tab) => tab.id)).toEqual(['tab-1'])
    expect(state.restoredRuntimeHostIdByWorkspaceSessionKey).toEqual({ [KEY]: HOST })
  }

  // Otherwise the kept row would show under an "Unknown" project header.
  it('keeps the unlisted workspace out of the sidebar while only the saved list is known', async () => {
    const state = (await hydrateOnStaleSavedList()).getState()
    expect(state.worktreesByRepo['repo-p1']?.map((row) => row.id)).toEqual([KEY])
    expect(sidebarRowIds(state)).not.toContain(KEY)
  })

  it('keeps a copied unlisted workspace hidden', async () => {
    const state = (await hydrateOnStaleSavedList()).getState()
    const copied = Object.fromEntries(
      Object.entries(state.worktreesByRepo).map(([repoId, rows]) => [
        repoId,
        rows.map((row) => ({ ...row, sortOrder: 1 }))
      ])
    )
    expect(sidebarRowIds({ ...state, worktreesByRepo: copied })).not.toContain(KEY)
  })

  it('drops the replaced distro’s workspace, tabs and binding when the live list lacks it', async () => {
    const state = await afterLiveList([hostRepo('other')])
    expect(state.worktreesByRepo['repo-p1'] ?? []).toEqual([])
    expect(state.tabsByWorktree[KEY]).toBeUndefined()
    // A kept binding would also hold off purgeHydratedWorktrees in every session.
    expect(state.restoredRuntimeHostIdByWorkspaceSessionKey).toEqual({})
  })

  // repo.list answers [] before the daemon's store loads.
  it('keeps the tabs when the live list is empty', async () => {
    expectWorkspaceKept(await afterLiveList([]))
  })

  // A paired host's list may be filtered to a teammate's projects.
  it('never drops on a host that is not a WSL host', async () => {
    const { wslMovedProjects } = replacedDistroGhostState()
    expectWorkspaceKept(
      await afterLiveList([hostRepo('other')], {
        wslMovedProjects,
        runtimeEnvironments: [publicRuntimeEnvironment({ id: 'wsl:ubuntu' })]
      })
    )
  })

  it('never drops a project the move journal does not name', async () => {
    expectWorkspaceKept(
      await afterLiveList([hostRepo('other')], {
        ...replacedDistroGhostState(),
        wslMovedProjects: []
      })
    )
  })

  it('adopts the workspace when the live list has the project', async () => {
    const state = await afterLiveList([hostRepo('other'), hostRepo('repo-p1')])
    expect(state.repos.find((repo) => repo.id === 'repo-p1')?.executionHostId).toBe(HOST)
    expect(state.tabsByWorktree[KEY]?.map((tab) => tab.id)).toEqual(['tab-1'])
    expect(state.restoredRuntimeHostIdByWorkspaceSessionKey).toEqual({ [KEY]: HOST })
    expect(sidebarRowIds(state)).toContain(KEY)
  })
})
