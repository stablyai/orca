import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../persistence/persistence-test-harness'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { notifyWslDiscoveryChanged } from '../../../wsl/discovery/wsl-discovery-change'
import { getAllowedRoots } from './filesystem-allowed-roots'

const NOW = 1_700_000_000_000

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-allowed-roots-cache-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('getAllowedRoots cache invalidation', () => {
  it('reuses frozen cached roots across session and activity writes, and invalidates on catalog or settings writes', async () => {
    const store = createStore()
    const wsDirA = resolve('/workspaces-a')
    const wsDirB = resolve('/workspaces-b')
    const repoA = resolve('/repos/a')
    const repoB = resolve('/repos/b')
    const groupDir = resolve('/groups/g1')
    const folderDir = resolve('/folders/f1')
    const projectMemberDir = resolve('/members/m1')
    const taskFolderDir = resolve('/tasks/t1')

    store.updateSettings({ workspaceDir: wsDirA })
    store.addRepo({
      id: 'repo-a',
      path: repoA,
      displayName: 'Repo A',
      badgeColor: '#000000',
      addedAt: NOW
    })

    const initial = await getAllowedRoots(store)
    expect(Object.isFrozen(initial)).toBe(true)
    expect(initial).toContain(repoA)
    expect(initial).toContain(wsDirA)

    // Unrelated session and activity writes must keep the cached roots intact.
    const wt = hostWorktreeTarget({
      id: `repo-a::${resolve('/work/wt-1')}`,
      hostId: LOCAL_EXECUTION_HOST_ID
    })
    store.setWorktreeMeta(wt, { lastActivityAt: 1 })
    const afterFirstMetaKey = await getAllowedRoots(store)
    store.setWorktreeMeta(wt, { lastActivityAt: 2, isUnread: true })
    store.patchWorkspaceSession({ activeWorktreeId: wt.id }, LOCAL_EXECUTION_HOST_ID)
    expect(await getAllowedRoots(store)).toBe(afterFirstMetaKey)

    // Adding and removing a repo invalidates immediately.
    store.addRepo({
      id: 'repo-b',
      path: repoB,
      displayName: 'Repo B',
      badgeColor: '#000000',
      addedAt: NOW + 1
    })
    const afterRepoAdd = await getAllowedRoots(store)
    expect(afterRepoAdd).toContain(repoB)
    store.removeProjectForHost({ id: 'repo-b', executionHostId: LOCAL_EXECUTION_HOST_ID })
    expect(await getAllowedRoots(store)).not.toContain(repoB)

    // Adding and deleting a project with member sourcePath invalidates immediately.
    const project = store.createProject({
      displayName: 'Multi',
      members: [
        {
          id: 'member-1',
          kind: 'folder',
          displayName: 'Member 1',
          sourcePath: projectMemberDir
        }
      ]
    })
    expect(await getAllowedRoots(store)).toContain(projectMemberDir)
    store.deleteStandaloneProject({ projectId: project.id })
    expect(await getAllowedRoots(store)).not.toContain(projectMemberDir)

    // Adding/removing project groups and folder workspaces invalidates immediately.
    const group = store.createProjectGroup({
      name: 'Group 1',
      parentPath: groupDir,
      createdFrom: 'folder-scan'
    })
    expect(await getAllowedRoots(store)).toContain(groupDir)
    const folder = store.createFolderWorkspace({
      projectGroupId: group.id,
      name: 'Folder 1',
      folderPath: folderDir
    })
    expect(await getAllowedRoots(store)).toContain(folderDir)
    store.removeFolderWorkspace(folder.id)
    expect(await getAllowedRoots(store)).not.toContain(folderDir)
    store.deleteProjectGroup(group.id)
    expect(await getAllowedRoots(store)).not.toContain(groupDir)

    // Updating workspaceDir invalidates immediately.
    store.updateSettings({ workspaceDir: wsDirB })
    const afterSettings = await getAllowedRoots(store)
    expect(afterSettings).toContain(wsDirB)
    expect(afterSettings).not.toContain(wsDirA)

    // Adding and removing a taskFolderRoot on existing worktree metadata invalidates immediately.
    store.setWorktreeMeta(wt, { taskFolderRoot: taskFolderDir })
    expect(await getAllowedRoots(store)).toContain(taskFolderDir)
    store.setWorktreeMeta(wt, { taskFolderRoot: undefined })
    expect(await getAllowedRoots(store)).not.toContain(taskFolderDir)
  })

  it('invalidates when WSL discovery revision changes', async () => {
    const store = createStore()
    store.addRepo({
      id: 'repo-a',
      path: resolve('/repos/a'),
      displayName: 'Repo A',
      badgeColor: '#000000',
      addedAt: NOW
    })
    const before = await getAllowedRoots(store)
    expect(await getAllowedRoots(store)).toBe(before)

    notifyWslDiscoveryChanged()
    const after = await getAllowedRoots(store)
    expect(after).not.toBe(before)
    expect(after).toEqual(before)
  })

  it('does not cache stale roots for test doubles without onStateWritten', async () => {
    const repos: Repo[] = [
      {
        id: 'repo-1',
        path: resolve('/mock/repo-1'),
        displayName: 'Mock 1',
        badgeColor: '#000000',
        addedAt: NOW
      }
    ]
    const narrowStore: Pick<RuntimeStore, 'getRepos' | 'getSettings'> = {
      getRepos: () => [...repos],
      getSettings: () => ({
        workspaceDir: '',
        nestWorkspaces: false,
        refreshLocalBaseRefOnWorktreeCreate: false,
        branchPrefix: 'orca/',
        branchPrefixCustom: ''
      })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double exercises the non-Store path of getAllowedRoots, which only reads getRepos and getSettings.
    const fakeStore = narrowStore as RuntimeStore

    expect(await getAllowedRoots(fakeStore)).toEqual([resolve('/mock/repo-1')])
    repos.push({
      id: 'repo-2',
      path: resolve('/mock/repo-2'),
      displayName: 'Mock 2',
      badgeColor: '#000000',
      addedAt: NOW + 1
    })
    expect(await getAllowedRoots(fakeStore)).toEqual([
      resolve('/mock/repo-1'),
      resolve('/mock/repo-2')
    ])
  })
})
