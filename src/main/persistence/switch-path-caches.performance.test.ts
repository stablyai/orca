import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as personKeys from '../../shared/workspace/identity/person-workspace-key'
import * as teammateOwner from '../../shared/workspace/identity/teammate-view-owner-name'
import { applyWorkspaceSessionEntriesPatch } from '../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionEntriesPatch } from '../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import { worktreeWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { getDefaultPersistedState } from '../../shared/topo-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import { getAllowedRoots } from '../ipc/filesystem/access/filesystem-allowed-roots'
import { closeTestStores, createStore, testState } from './persistence-test-harness'
import { windowSessionWrite } from './window-session-write'

const NOW = 1_700_000_000_000

function buildSession(count: number): WorkspaceSessionState {
  const base = getDefaultPersistedState('/tmp/home').workspaceSession
  const tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] = {}
  const unifiedTabs: NonNullable<WorkspaceSessionState['unifiedTabs']> = {}
  const terminalLayoutsByTabId: WorkspaceSessionState['terminalLayoutsByTabId'] = {}
  const lastVisitedAtByWorktreeId: NonNullable<WorkspaceSessionState['lastVisitedAtByWorktreeId']> =
    {}
  const activeTabIdByWorktree: NonNullable<WorkspaceSessionState['activeTabIdByWorktree']> = {}

  for (let i = 0; i < count; i += 1) {
    const wt = `repo-1::/work/wt-${i}`
    const tabId = `tab-${i}`
    tabsByWorktree[wt] = [
      {
        id: tabId,
        ptyId: `pty-${i}`,
        worktreeId: wt,
        title: `Terminal ${i}`,
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: NOW
      }
    ]
    unifiedTabs[wt] = [
      {
        id: tabId,
        entityId: tabId,
        groupId: `group-${i}`,
        worktreeId: wt,
        contentType: 'terminal',
        label: `Terminal ${i}`,
        customLabel: null,
        color: null,
        sortOrder: 0,
        createdAt: NOW
      }
    ]
    terminalLayoutsByTabId[tabId] = {
      root: { type: 'leaf', leafId: `leaf-${i}` },
      activeLeafId: `leaf-${i}`,
      expandedLeafId: null,
      ptyIdsByLeafId: { [`leaf-${i}`]: `pty-${i}` }
    }
    lastVisitedAtByWorktreeId[wt] = NOW + i
    activeTabIdByWorktree[wt] = tabId
  }

  return {
    ...base,
    activeRepoId: 'repo-1',
    activeWorktreeId: 'repo-1::/work/wt-0',
    activeWorkspaceKey: worktreeWorkspaceKey('repo-1::/work/wt-0'),
    activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
    activeTabId: 'tab-0',
    tabsByWorktree,
    unifiedTabs,
    terminalLayoutsByTabId,
    lastVisitedAtByWorktreeId,
    activeTabIdByWorktree
  }
}

function measureSwitchSessionChecks(workspaceCount: number, switches: number): number {
  let stored = buildSession(workspaceCount)
  const applySwitch = (index: number): void => {
    const wt = `repo-1::/work/wt-${index % workspaceCount}`
    const tabId = `tab-${index % workspaceCount}`
    const entries: WorkspaceSessionEntriesPatch = {
      fields: {
        activeRepoId: 'repo-1',
        activeWorktreeId: wt,
        activeWorkspaceKey: worktreeWorkspaceKey(wt),
        activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
        activeTabId: tabId
      },
      entries: {
        lastVisitedAtByWorktreeId: { set: { [wt]: NOW + 10_000 + index }, remove: [] }
      }
    }
    const patch = applyWorkspaceSessionEntriesPatch(stored, entries)
    const written = windowSessionWrite(LOCAL_EXECUTION_HOST_ID, patch, stored, entries)
    expect(written).not.toBeNull()
    stored = { ...stored, ...written }
  }

  // Warm the WeakMap cache on the initial snapshot.
  applySwitch(0)

  const personKeySpy = vi.spyOn(personKeys, 'isPersonWorkspaceKey')
  const viewPtySpy = vi.spyOn(teammateOwner, 'isTeammateViewPtyId')
  const viewHostSpy = vi.spyOn(teammateOwner, 'isTeammateViewHostId')
  for (let i = 1; i <= switches; i += 1) {
    applySwitch(i)
  }
  const totalChecks =
    personKeySpy.mock.calls.length + viewPtySpy.mock.calls.length + viewHostSpy.mock.calls.length
  personKeySpy.mockRestore()
  viewPtySpy.mockRestore()
  viewHostSpy.mockRestore()
  return totalChecks
}

async function measureWarmAllowedRootsReads(repoCount: number, lookups: number): Promise<number> {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  testState.dir = mkdtempSync(join(tmpdir(), 'topo-switch-path-roots-'))
  const store = createStore()
  const workspaceDir = resolve('/workspaces')
  store.updateSettings({ workspaceDir })
  for (let i = 0; i < repoCount; i += 1) {
    store.addRepo({
      id: `repo-${i}`,
      path: resolve(`/repos/repo-${i}`),
      displayName: `Repo ${i}`,
      badgeColor: '#000000',
      addedAt: NOW
    })
  }
  const target = hostWorktreeTarget({
    id: `repo-0::${resolve('/work/wt-0')}`,
    hostId: LOCAL_EXECUTION_HOST_ID
  })
  store.setWorktreeMeta(target, { lastActivityAt: 1 })

  // Warm cache once.
  const initialRoots = await getAllowedRoots(store)
  expect(initialRoots.length).toBeGreaterThanOrEqual(repoCount)

  const getReposSpy = vi.spyOn(store, 'getRepos')
  const getProjectsSpy = vi.spyOn(store, 'getProjects')
  const getGroupsSpy = vi.spyOn(store, 'getProjectGroups')
  const getFoldersSpy = vi.spyOn(store, 'getFolderWorkspaces')

  for (let i = 0; i < lookups; i += 1) {
    store.setWorktreeMeta(target, { lastActivityAt: i + 2 })
    store.patchWorkspaceSession({ activeWorktreeId: target.id }, LOCAL_EXECUTION_HOST_ID)
    const roots = await getAllowedRoots(store)
    expect(roots).toBe(initialRoots)
  }

  const totalStoreReads =
    getReposSpy.mock.calls.length +
    getProjectsSpy.mock.calls.length +
    getGroupsSpy.mock.calls.length +
    getFoldersSpy.mock.calls.length
  getReposSpy.mockRestore()
  getProjectsSpy.mockRestore()
  getGroupsSpy.mockRestore()
  getFoldersSpy.mockRestore()

  // Adding a repo must invalidate the cache immediately.
  const addedPath = resolve('/repos/added-after-warm')
  store.addRepo({
    id: 'repo-added',
    path: addedPath,
    displayName: 'Added',
    badgeColor: '#000000',
    addedAt: NOW + 1
  })
  const updatedRoots = await getAllowedRoots(store)
  expect(updatedRoots).toContain(addedPath)

  return totalStoreReads
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  testState.dir = mkdtempSync(join(tmpdir(), 'topo-switch-path-caches-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('off-main switch-path caches performance contract', () => {
  // Guards worktree-switch session writes against scanning every workspace on every patch-entries call.
  it('keeps teammate checks O(1) across 100 vs 1,000 workspaces during repeated switch patches', () => {
    const switches = 10
    const checksAt100 = measureSwitchSessionChecks(100, switches)
    const checksAt1000 = measureSwitchSessionChecks(1_000, switches)

    expect(checksAt100).toBe(60)
    expect(checksAt1000).toBe(60)
  })

  // Guards filesystem authorization against recomputing allowed roots on every switch IPC call.
  it('reuses cached allowed roots across 100 vs 1,000 repos between activity/session writes', async () => {
    const lookups = 10
    const readsAt100 = await measureWarmAllowedRootsReads(100, lookups)
    const readsAt1000 = await measureWarmAllowedRootsReads(1_000, lookups)

    expect(readsAt100).toBe(0)
    expect(readsAt1000).toBe(0)
  })
})
