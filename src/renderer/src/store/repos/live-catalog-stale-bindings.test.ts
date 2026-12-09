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
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { createTestStore } from '../testing/app-store-test-fixture'
import { makeTab } from '../terminals/testing/terminal-tab.test-fixture'
import type { AppState } from '../types'
import type * as CatalogMerge from './repo-catalog-merge'
import type * as VisibilitySettings from '../slices/settings/worktree-visibility-owner-settings'

const HOST = toRuntimeExecutionHostId('wsl:ubuntu')
const KEY = 'repo-p1::/home/dev/p1'
const PERSON_KEY = personWorkspaceKey({ folderWorkspaceId: 'f1', botId: 'b1', accountId: 'a1' })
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
  store.getState().hydrateWorkspaceSession(session, {
    runtimeHostIdByWorkspaceSessionKey: { [KEY]: HOST, [PERSON_KEY]: HOST }
  })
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
    hideWorkspacesByStatus: false,
    hiddenWorkspaceStatusIds: [],
    statusColumns: { workspaceStatuses: [] },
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

  async function afterLiveLists(lists: Repo[][], extra?: Partial<AppState>) {
    const store = await hydrateOnStaleSavedList(extra)
    for (const repos of lists) {
      live.repos = repos
      await store.getState().fetchRuntimeEnvironmentRepos('wsl:ubuntu')
    }
    return store
  }

  function expectWorkspaceKept(state: AppState): void {
    expect(state.tabsByWorktree[KEY]?.map((tab) => tab.id)).toEqual(['tab-1'])
    expect(state.activeWorktreeId).toBe(KEY)
    expect(state.restoredRuntimeHostIdByWorkspaceSessionKey[KEY]).toBe(HOST)
  }

  // Otherwise the kept row would show under an "Unknown" project header.
  it('keeps the unlisted workspace out of the sidebar while its host lacks the project', async () => {
    const state = (await hydrateOnStaleSavedList()).getState()
    expect(state.worktreesByRepo['repo-p1']?.map((row) => row.id)).toEqual([KEY])
    expect(sidebarRowIds(state)).not.toContain(KEY)
  })

  it('keeps it hidden after a metadata update copies the row', async () => {
    const store = await hydrateOnStaleSavedList()
    const before = store.getState().worktreesByRepo['repo-p1']?.[0]
    void store.getState().updateWorktreeMeta(KEY, { comment: 'note' }, { executionHostId: HOST })
    const state = store.getState()
    expect(state.worktreesByRepo['repo-p1']?.[0]).not.toBe(before)
    expect(sidebarRowIds(state)).not.toContain(KEY)
  })

  it('drops only the replaced distro’s row and binding when the live list lacks it', async () => {
    const state = (await afterLiveLists([[hostRepo('other')]])).getState()
    expect(state.worktreesByRepo['repo-p1'] ?? []).toEqual([])
    // Tabs stay and age out, as for any dropped project.
    expect(state.tabsByWorktree[KEY]?.map((tab) => tab.id)).toEqual(['tab-1'])
    // A kept binding would hold off purgeHydratedWorktrees in every session.
    expect(state.restoredRuntimeHostIdByWorkspaceSessionKey[KEY]).toBeUndefined()
  })

  // repo.list answers [] before the daemon's store loads; the full list then adopts the workspace.
  it('keeps tabs and the active workspace through an empty, then full, live list', async () => {
    const store = await afterLiveLists([[], [hostRepo('other'), hostRepo('repo-p1')]])
    expectWorkspaceKept(store.getState())
    expect(sidebarRowIds(store.getState())).toContain(KEY)
  })

  // A partial list looks like the ghost, so it may cost the binding, never the tabs.
  it('keeps tabs and the active workspace through a partial, then full, live list', async () => {
    const store = await afterLiveLists([
      [hostRepo('other')],
      [hostRepo('other'), hostRepo('repo-p1')]
    ])
    const state = store.getState()
    expect(state.tabsByWorktree[KEY]?.map((tab) => tab.id)).toEqual(['tab-1'])
    expect(state.activeWorktreeId).toBe(KEY)
  })

  // A paired host's list may be filtered to a teammate's projects.
  it('never drops on a host that is not a WSL host', async () => {
    const { wslMovedProjects } = replacedDistroGhostState()
    const store = await afterLiveLists([[hostRepo('other')]], {
      wslMovedProjects,
      runtimeEnvironments: [publicRuntimeEnvironment({ id: 'wsl:ubuntu' })]
    })
    expectWorkspaceKept(store.getState())
  })

  it('never drops a project the move journal does not name', async () => {
    const store = await afterLiveLists([[hostRepo('other')]], {
      ...replacedDistroGhostState(),
      wslMovedProjects: []
    })
    expectWorkspaceKept(store.getState())
  })

  // Even a journal entry under its id must not make a non-checkout key a ghost.
  it('leaves a person workspace’s binding alone', async () => {
    const ghost = replacedDistroGhostState()
    const store = await afterLiveLists([[hostRepo('other')]], {
      ...ghost,
      wslMovedProjects: [
        ...ghost.wslMovedProjects,
        { ...ghost.wslMovedProjects[0], id: PERSON_KEY }
      ]
    })
    expect(store.getState().restoredRuntimeHostIdByWorkspaceSessionKey[PERSON_KEY]).toBe(HOST)
  })
})
