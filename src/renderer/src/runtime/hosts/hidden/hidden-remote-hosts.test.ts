// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { getDefaultNotificationSettings } from '../../../../../shared/notifications/notification-settings-defaults'
import { getHiddenExecutionHostIdSet } from '../../../../../shared/execution-host/hidden-remote-hosts'
import { filterThreadsByActivityScope } from '@/components/activity/thread-list/activity-scope-filter'
import { withOpenedEntry } from '@/components/activity/inbox/activity-inbox-opened'
import {
  countUnreadFolderRows,
  countUnreadWorktreesInBucket
} from '@/attention/unread/unread-badge-count'
import { isWorkspaceNotificationMutedBySidebarFilters } from '@/attention/hidden-workspace-notification-mute'
import { reconcileActiveWorkspaceForHiddenHosts, setRemoteHostHidden } from './hidden-remote-hosts'
import type { AgentPaneThread } from '@/components/activity/threads/activity-thread-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

afterEach(() => {
  vi.restoreAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const localRepo: Repo = {
  id: 'repo-local',
  path: '/tmp/local',
  displayName: 'local',
  badgeColor: '#000',
  addedAt: 1,
  executionHostId: 'local'
}

const remoteRepo: Repo = {
  id: 'repo-remote',
  path: '/srv/remote',
  displayName: 'remote',
  badgeColor: '#111',
  addedAt: 2,
  executionHostId: 'runtime:env-prod'
}

const localWorktree = makeWorktree({
  id: 'repo-local::/tmp/local/wt-1',
  repoId: 'repo-local',
  path: '/tmp/local/wt-1',
  displayName: 'wt-1',
  branch: 'main',
  isMainWorktree: true,
  isArchived: false,
  isUnread: true,
  hostId: 'local'
})

const remoteWorktree = makeWorktree({
  id: 'repo-remote::/srv/remote/wt-2',
  repoId: 'repo-remote',
  path: '/srv/remote/wt-2',
  displayName: 'wt-2',
  branch: 'feat',
  isMainWorktree: false,
  isArchived: false,
  isUnread: true,
  hostId: 'runtime:env-prod'
})

function makeThread(paneKey: string, worktree: typeof localWorktree, repo: Repo): AgentPaneThread {
  return {
    paneKey,
    worktree,
    repo,
    tab: {
      id: paneKey.split(':')[0],
      ptyId: null,
      worktreeId: worktree.id,
      title: 'Agent',
      customTitle: null,
      color: null,
      isPinned: false,
      sortOrder: 0,
      createdAt: 1
    },
    paneTitle: 'Agent',
    agentType: 'claude',
    currentAgentState: null,
    currentAgentEntry: null,
    latestTimestamp: 1,
    latestEvent: null,
    events: [],
    responsePreview: '',
    unread: true
  }
}

describe('hidden remote host integration across notifications, unread badge, activity, and active selection', () => {
  it('mutes renderer workspace attention even when notifyHiddenWorkspaces is on', () => {
    useAppStore.setState({
      settings: createGlobalSettingsFixture({
        hiddenExecutionHostIds: ['runtime:env-prod'],
        notifications: {
          ...getDefaultNotificationSettings(),
          notifyHiddenWorkspaces: true
        }
      }),
      repos: [localRepo, remoteRepo],
      worktreesByRepo: {
        'repo-local': [localWorktree],
        'repo-remote': [remoteWorktree]
      }
    })
    const state = useAppStore.getState()
    expect(isWorkspaceNotificationMutedBySidebarFilters(state, new Map(), remoteWorktree.id)).toBe(
      true
    )
    expect(
      isWorkspaceNotificationMutedBySidebarFilters(
        state,
        new Map(),
        'unknown-id',
        'runtime:env-prod'
      )
    ).toBe(true)
    expect(isWorkspaceNotificationMutedBySidebarFilters(state, new Map(), localWorktree.id)).toBe(
      false
    )
  })

  it('excludes hidden host worktrees and folder workspaces from unread badge counts and restores when unhidden', () => {
    const repoMap = new Map<string, Repo>([
      [localRepo.id, localRepo],
      [remoteRepo.id, remoteRepo]
    ])
    const hidden = getHiddenExecutionHostIdSet({ hiddenExecutionHostIds: ['runtime:env-prod'] })
    const hiddenBucket = countUnreadWorktreesInBucket([localWorktree, remoteWorktree], {
      repoMap,
      visibleHostIds: null,
      hiddenHostIds: hidden,
      defaultHostId: 'local',
      hiddenOtherDevicePairings: null
    })
    expect(hiddenBucket.count).toBe(1)

    const restoredBucket = countUnreadWorktreesInBucket([localWorktree, remoteWorktree], {
      repoMap,
      visibleHostIds: null,
      hiddenHostIds: new Set(),
      defaultHostId: 'local',
      hiddenOtherDevicePairings: null
    })
    expect(restoredBucket.count).toBe(2)

    const projectGroups: ProjectGroup[] = [
      {
        id: 'pg-local',
        name: 'local',
        parentPath: null,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 0,
        isCollapsed: false,
        color: null,
        createdAt: 1,
        updatedAt: 1,
        executionHostId: 'local'
      },
      {
        id: 'pg-remote',
        name: 'remote',
        parentPath: null,
        parentGroupId: null,
        createdFrom: 'manual',
        tabOrder: 1,
        isCollapsed: false,
        color: null,
        createdAt: 1,
        updatedAt: 1,
        executionHostId: 'runtime:env-prod'
      }
    ]
    const folders: FolderWorkspace[] = [
      {
        id: 'f-local',
        projectGroupId: 'pg-local',
        name: 'local-folder',
        folderPath: '/tmp/f-local',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: true,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1,
        createdAt: 1,
        updatedAt: 1,
        executionHostId: 'local'
      },
      {
        id: 'f-remote',
        projectGroupId: 'pg-remote',
        name: 'remote-folder',
        folderPath: '/srv/f-remote',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: true,
        isPinned: false,
        sortOrder: 1,
        lastActivityAt: 1,
        createdAt: 1,
        updatedAt: 1,
        executionHostId: 'runtime:env-prod'
      }
    ]
    expect(
      countUnreadFolderRows({
        folders,
        projectGroups,
        visibleHostIds: null,
        hiddenHostIds: hidden,
        defaultHostId: 'local',
        hiddenOtherDevicePairings: null
      })
    ).toBe(1)
  })

  it('excludes hidden host threads from Activity scope even when selected/exempt', () => {
    const hidden = getHiddenExecutionHostIdSet({ hiddenExecutionHostIds: ['runtime:env-prod'] })
    const localThread = makeThread('tab-1:leaf-1', localWorktree, localRepo)
    const remoteThread = makeThread('tab-2:leaf-1', remoteWorktree, remoteRepo)

    const result = filterThreadsByActivityScope({
      threads: [localThread, remoteThread],
      scope: {
        visibleHostIds: null,
        hiddenHostIds: hidden,
        filterRepoIds: [],
        defaultHostId: 'local',
        hideWorkspacesFromOtherDevices: false,
        pairedDeviceIdsByEnvironment: new Map(),
        hideAutomationGeneratedWorkspaces: false,
        hideCliCreatedWorkspaces: false
      },
      exemptPaneKey: remoteThread.paneKey
    })
    expect(result.threads.map((thread) => thread.paneKey)).toEqual([localThread.paneKey])
    expect(result.hiddenCount).toBe(1)
  })

  it('switches away from an active workspace on a newly hidden host and persists hide/unhide', async () => {
    const updateSettingsOrThrow = vi.fn(async (updates: Partial<GlobalSettings>) => {
      const current = useAppStore.getState().settings ?? createGlobalSettingsFixture()
      useAppStore.setState({
        settings: {
          ...current,
          ...updates
        }
      })
    })
    const setActiveWorktree = vi.fn((worktreeId: string | null) => {
      useAppStore.setState({
        activeWorktreeId: worktreeId,
        activeWorkspaceExecutionHostId: worktreeId ? 'local' : null
      })
      return true
    })
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ hiddenExecutionHostIds: [] }),
      repos: [remoteRepo],
      worktreesByRepo: { 'repo-remote': [remoteWorktree] },
      activeWorktreeId: remoteWorktree.id,
      activeWorkspaceExecutionHostId: 'runtime:env-prod',
      updateSettingsOrThrow,
      setActiveWorktree
    })

    await setRemoteHostHidden('runtime:env-prod', true)
    expect(updateSettingsOrThrow).toHaveBeenCalledWith({
      hiddenExecutionHostIds: ['runtime:env-prod']
    })
    expect(setActiveWorktree).toHaveBeenCalledWith(null)
    expect(useAppStore.getState().activeWorktreeId).toBeNull()

    await setRemoteHostHidden('runtime:env-prod', false)
    expect(updateSettingsOrThrow).toHaveBeenLastCalledWith({
      hiddenExecutionHostIds: []
    })

    // Reconciling when already on a local workspace leaves selection intact.
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ hiddenExecutionHostIds: ['runtime:env-prod'] }),
      activeWorktreeId: localWorktree.id,
      activeWorkspaceExecutionHostId: 'local'
    })
    setActiveWorktree.mockClear()
    reconcileActiveWorkspaceForHiddenHosts()
    expect(setActiveWorktree).not.toHaveBeenCalled()
  })

  it('serializes concurrent hide/show toggles and skips reconciliation when persistence throws', async () => {
    let releaseFirst: () => void = () => {}
    let callCount = 0
    const updateSettingsOrThrow = vi.fn(async (updates: Partial<GlobalSettings>) => {
      callCount += 1
      if (callCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve
        })
      }
      const current = useAppStore.getState().settings ?? createGlobalSettingsFixture()
      useAppStore.setState({
        settings: {
          ...current,
          ...updates
        }
      })
    })
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ hiddenExecutionHostIds: [] }),
      repos: [remoteRepo],
      worktreesByRepo: { 'repo-remote': [remoteWorktree] },
      updateSettingsOrThrow
    })

    const first = setRemoteHostHidden('runtime:env-prod', true)
    const second = setRemoteHostHidden('ssh:staging-box', true)
    await Promise.resolve()
    releaseFirst()
    await Promise.all([first, second])

    expect(useAppStore.getState().settings?.hiddenExecutionHostIds).toEqual([
      'runtime:env-prod',
      'ssh:staging-box'
    ])

    const setActiveWorktree = vi.fn(() => true)
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ hiddenExecutionHostIds: [] }),
      activeWorktreeId: remoteWorktree.id,
      activeWorkspaceExecutionHostId: 'runtime:env-prod',
      updateSettingsOrThrow: vi.fn(async () => {
        throw new Error('disk full')
      }),
      setActiveWorktree
    })

    await expect(setRemoteHostHidden('runtime:env-prod', true)).rejects.toThrow('disk full')
    expect(setActiveWorktree).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeWorktreeId).toBe(remoteWorktree.id)
  })

  it('reconciles active workspace using saved nextIds even when store publication fence leaves stale settings', async () => {
    const setActiveWorktree = vi.fn((worktreeId: string | null) => {
      useAppStore.setState({
        activeWorktreeId: worktreeId,
        activeWorkspaceExecutionHostId: worktreeId ? 'local' : null
      })
      return true
    })
    useAppStore.setState({
      settings: createGlobalSettingsFixture({ hiddenExecutionHostIds: [] }),
      repos: [remoteRepo],
      worktreesByRepo: { 'repo-remote': [remoteWorktree] },
      activeWorktreeId: remoteWorktree.id,
      activeWorkspaceExecutionHostId: 'runtime:env-prod',
      // Simulate a superseded publication fence: save succeeds, but state.settings still holds old IDs.
      updateSettingsOrThrow: vi.fn(async () => {}),
      setActiveWorktree
    })

    await setRemoteHostHidden('runtime:env-prod', true)
    expect(setActiveWorktree).toHaveBeenCalledWith(null)
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
  })

  it('drops a retained opened Activity Inbox entry once its host becomes hidden', () => {
    const hidden = getHiddenExecutionHostIdSet({ hiddenExecutionHostIds: ['runtime:env-prod'] })
    const remoteThread = makeThread('tab-2:leaf-1', remoteWorktree, remoteRepo)
    const opened = {
      kind: 'agent' as const,
      key: `agent:${remoteThread.paneKey}`,
      at: 1,
      thread: remoteThread,
      ask: false,
      read: true,
      bot: null
    }
    expect(withOpenedEntry([], opened, [remoteThread], undefined, hidden)).toEqual([])
    expect(withOpenedEntry([], opened, [remoteThread], undefined, new Set())).toHaveLength(1)
  })
})
