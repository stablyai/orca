// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HostQualifiedDetectedWorktreeResult } from '../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import type {
  DirectSshWorktreeFetchOptions,
  WorktreeFetchOptions
} from '@/store/slices/worktrees/listing/worktree-fetch-options'
import { useAppStore } from '@/store'
import { makeTabGroup, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { buildWorktreeRenameState } from '@/store/slices/worktrees/session/worktree-identity-rename-state'
import { applyMultiRepoProjectUpgradeResult } from './project-group-upgrade'

const initial = useAppStore.getState()

const OLD_WORKTREE_ID = 'folder:ws-1'
const NEW_WORKTREE_ID = 'repo-anchor::/projects/acme::workspace:ws-1'

afterEach(() => {
  vi.restoreAllMocks()
  useAppStore.setState(initial, true)
})

function seedFolderWorkspaceTabs(): void {
  const tab = makeUnifiedTab({
    id: 'agent-tab-1',
    worktreeId: OLD_WORKTREE_ID,
    groupId: 'group-1',
    contentType: 'agent-session',
    entityId: 'session-agy-1',
    sortOrder: 0,
    createdAt: 100
  })
  const group = makeTabGroup({
    id: 'group-1',
    worktreeId: OLD_WORKTREE_ID,
    tabOrder: [tab.id],
    activeTabId: tab.id
  })
  useAppStore.setState({
    activeWorktreeId: OLD_WORKTREE_ID,
    activeWorkspaceKey: OLD_WORKTREE_ID,
    unifiedTabsByWorktree: { [OLD_WORKTREE_ID]: [tab] },
    groupsByWorktree: { [OLD_WORKTREE_ID]: [group] },
    activeGroupIdByWorktree: { [OLD_WORKTREE_ID]: 'group-1' }
  })
}

describe('project-group Multi-Repo upgrade renderer migration', () => {
  it('migrates folder workspace keys including activeWorkspaceKey in buildWorktreeRenameState', () => {
    seedFolderWorkspaceTabs()
    const patch = buildWorktreeRenameState(useAppStore.getState(), OLD_WORKTREE_ID, NEW_WORKTREE_ID)

    expect(patch.activeWorktreeId).toBe(NEW_WORKTREE_ID)
    expect(patch.activeWorkspaceKey).toBe(`worktree:${NEW_WORKTREE_ID}`)
    expect(patch.unifiedTabsByWorktree?.[OLD_WORKTREE_ID]).toBeUndefined()
    expect(patch.unifiedTabsByWorktree?.[NEW_WORKTREE_ID]?.map((t) => t.worktreeId)).toEqual([
      NEW_WORKTREE_ID
    ])
    expect(patch.groupsByWorktree?.[NEW_WORKTREE_ID]?.map((g) => g.worktreeId)).toEqual([
      NEW_WORKTREE_ID
    ])
  })

  it('migrates worktree identity before refreshing catalogs and fetches anchor repo worktrees', async () => {
    seedFolderWorkspaceTabs()
    let activeIdAtFetch: string | null = null
    let tabsAtFetch: number | undefined
    const fetchReposForAllHosts = vi.fn(async () => {
      const s = useAppStore.getState()
      activeIdAtFetch = s.activeWorktreeId
      tabsAtFetch = s.unifiedTabsByWorktree[NEW_WORKTREE_ID]?.length
    })
    const fetchProjectGroupsForAllHosts = vi.fn(async () => {})
    const fetchFolderWorkspacesForAllHosts = vi.fn(async () => {})
    const fetchWorktreesSpy = vi.fn()
    function fetchWorktrees(
      repoId: string,
      options: DirectSshWorktreeFetchOptions
    ): Promise<HostQualifiedDetectedWorktreeResult>
    function fetchWorktrees(repoId: string, options?: WorktreeFetchOptions): Promise<boolean>
    function fetchWorktrees(
      repoId: string,
      options?: DirectSshWorktreeFetchOptions | WorktreeFetchOptions
    ): Promise<HostQualifiedDetectedWorktreeResult | boolean> {
      fetchWorktreesSpy(repoId, options)
      if (options && 'directSshAuthority' in options) {
        return initial.fetchWorktrees(repoId, options)
      }
      return Promise.resolve(true)
    }

    useAppStore.setState({
      fetchReposForAllHosts,
      fetchProjectGroupsForAllHosts,
      fetchFolderWorkspacesForAllHosts,
      fetchWorktrees
    })

    await applyMultiRepoProjectUpgradeResult({
      upgraded: true,
      projectId: 'proj-1',
      repoId: 'repo-anchor',
      migratedWorktreeIds: [[OLD_WORKTREE_ID, NEW_WORKTREE_ID]]
    })

    expect(activeIdAtFetch).toBe(NEW_WORKTREE_ID)
    expect(tabsAtFetch).toBe(1)
    expect(useAppStore.getState().activeWorkspaceKey).toBe(`worktree:${NEW_WORKTREE_ID}`)
    expect(fetchReposForAllHosts).toHaveBeenCalledTimes(1)
    expect(fetchProjectGroupsForAllHosts).toHaveBeenCalledTimes(1)
    expect(fetchFolderWorkspacesForAllHosts).toHaveBeenCalledTimes(1)
    expect(fetchWorktreesSpy).toHaveBeenCalledWith('repo-anchor', {
      forceLocalOwner: true,
      forceFresh: true
    })
  })

  it('is a no-op when upgrade did not run', async () => {
    const fetchReposForAllHosts = vi.fn(async () => {})
    useAppStore.setState({ fetchReposForAllHosts })

    await applyMultiRepoProjectUpgradeResult({ upgraded: false })
    expect(fetchReposForAllHosts).not.toHaveBeenCalled()
  })

  it('preserves remote host-twin tabs, group, and selection when local folder twin upgrades', async () => {
    const localTab = makeUnifiedTab({
      id: 'local-agent-tab',
      worktreeId: OLD_WORKTREE_ID,
      groupId: 'group-1',
      executionHostId: 'local',
      contentType: 'agent-session',
      entityId: 'session-local',
      sortOrder: 0,
      createdAt: 100
    })
    const remoteTab = makeUnifiedTab({
      id: 'remote-agent-tab',
      worktreeId: OLD_WORKTREE_ID,
      groupId: 'group-1',
      executionHostId: 'ssh:remote-box',
      contentType: 'agent-session',
      entityId: 'session-remote',
      sortOrder: 1,
      createdAt: 101
    })
    const group = makeTabGroup({
      id: 'group-1',
      worktreeId: OLD_WORKTREE_ID,
      tabOrder: [localTab.id, remoteTab.id],
      activeTabId: remoteTab.id
    })

    const fetchReposForAllHosts = vi.fn(async () => {})
    const fetchProjectGroupsForAllHosts = vi.fn(async () => {})
    const fetchFolderWorkspacesForAllHosts = vi.fn(async () => {})
    const fetchWorktreesSpy = vi.fn()
    function fetchWorktrees(
      repoId: string,
      options: DirectSshWorktreeFetchOptions
    ): Promise<HostQualifiedDetectedWorktreeResult>
    function fetchWorktrees(repoId: string, options?: WorktreeFetchOptions): Promise<boolean>
    function fetchWorktrees(
      repoId: string,
      options?: DirectSshWorktreeFetchOptions | WorktreeFetchOptions
    ): Promise<HostQualifiedDetectedWorktreeResult | boolean> {
      fetchWorktreesSpy(repoId, options)
      if (options && 'directSshAuthority' in options) {
        return initial.fetchWorktrees(repoId, options)
      }
      return Promise.resolve(true)
    }

    useAppStore.setState({
      activeWorktreeId: OLD_WORKTREE_ID,
      activeWorkspaceKey: OLD_WORKTREE_ID,
      activeWorkspaceExecutionHostId: 'ssh:remote-box',
      unifiedTabsByWorktree: { [OLD_WORKTREE_ID]: [localTab, remoteTab] },
      groupsByWorktree: { [OLD_WORKTREE_ID]: [group] },
      activeGroupIdByWorktree: { [OLD_WORKTREE_ID]: 'group-1' },
      fetchReposForAllHosts,
      fetchProjectGroupsForAllHosts,
      fetchFolderWorkspacesForAllHosts,
      fetchWorktrees
    })

    await applyMultiRepoProjectUpgradeResult({
      upgraded: true,
      projectId: 'proj-1',
      repoId: 'repo-anchor',
      migratedWorktreeIds: [[OLD_WORKTREE_ID, NEW_WORKTREE_ID]]
    })

    const next = useAppStore.getState()
    expect(next.unifiedTabsByWorktree[NEW_WORKTREE_ID]?.map((t) => [t.id, t.worktreeId])).toEqual([
      [localTab.id, NEW_WORKTREE_ID]
    ])
    expect(next.unifiedTabsByWorktree[OLD_WORKTREE_ID]?.map((t) => [t.id, t.worktreeId])).toEqual([
      [remoteTab.id, OLD_WORKTREE_ID]
    ])
    expect(next.groupsByWorktree[NEW_WORKTREE_ID]?.map((g) => [g.worktreeId, g.tabOrder])).toEqual([
      [NEW_WORKTREE_ID, [localTab.id]]
    ])
    expect(next.groupsByWorktree[OLD_WORKTREE_ID]?.map((g) => [g.worktreeId, g.tabOrder])).toEqual([
      [OLD_WORKTREE_ID, [remoteTab.id]]
    ])
    expect(next.activeWorktreeId).toBe(OLD_WORKTREE_ID)
    expect(next.activeWorkspaceKey).toBe(OLD_WORKTREE_ID)
    expect(next.activeWorkspaceExecutionHostId).toBe('ssh:remote-box')
  })
})
