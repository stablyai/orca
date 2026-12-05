import { describe, expect, it } from 'vitest'
import { isWorkspaceNotificationMutedBySidebarFilters } from './hidden-workspace-notification-mute'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { ALL_EXECUTION_HOSTS_SCOPE } from '../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'

const EMPTY_STATUSES: RuntimeStatuses = new Map()

function makeState(overrides: Partial<AppState> = {}): AppState {
  const repoA = {
    id: 'repo-a',
    path: '/repos/repo-a',
    displayName: 'Repo A',
    badgeColor: 'auto',
    addedAt: 1
  }
  const repoB = {
    id: 'repo-b',
    path: '/repos/repo-b',
    displayName: 'Repo B',
    badgeColor: 'auto',
    addedAt: 1
  }
  const mainHidden = makeWorktree({
    id: 'repo-a::/main',
    repoId: 'repo-a',
    branch: 'refs/heads/main',
    isMainWorktree: true
  })
  const featureSibling = makeWorktree({
    id: 'repo-a::/feature',
    repoId: 'repo-a',
    branch: 'refs/heads/feature'
  })
  const cliHidden = makeWorktree({
    id: 'repo-a::/cli',
    repoId: 'repo-a',
    branch: 'refs/heads/cli-branch',
    cliProvenance: { kind: 'created-by-cli', createdAt: 1 }
  })
  const singleMainVisible = makeWorktree({
    id: 'repo-b::/main',
    repoId: 'repo-b',
    branch: 'refs/heads/main',
    isMainWorktree: true
  })

  const defaults = getDefaultSettings('/tmp')
  return {
    ...useAppStore.getState(),
    settings: {
      ...defaults,
      notifications: { ...defaults.notifications, notifyHiddenWorkspaces: false }
    },
    persistedUIReady: true,
    workspaceSessionReady: true,
    repos: [repoA, repoB],
    worktreesByRepo: {
      'repo-a': [mainHidden, featureSibling, cliHidden],
      'repo-b': [singleMainVisible]
    },
    folderWorkspaces: [],
    filterRepoIds: [],
    showSleepingWorkspaces: true,
    alwaysShowDefaultBranchWorkspace: true,
    hideDefaultBranchWorkspace: true,
    hideAutomationGeneratedWorkspaces: false,
    hideCliCreatedWorkspaces: false,
    hideDetachedHeadWorkspaces: false,
    hideWorkspacesFromOtherDevices: false,
    workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE,
    visibleWorkspaceHostIds: null,
    tabsByWorktree: {},
    ptyIdsByTabId: {},
    browserTabsByWorktree: {},
    unifiedTabsByWorktree: {},
    structuredChatSleptAtByPaneKey: {},
    runtimeEnvironments: [],
    worktreeLineageById: {},
    sortBy: 'smart',
    ...overrides
  }
}

describe('isWorkspaceNotificationMutedBySidebarFilters (STA-21381)', () => {
  it('never mutes hidden default branches or visible main checkouts, even when another filter is active', () => {
    const defaultHideOnly = makeState()
    expect(
      isWorkspaceNotificationMutedBySidebarFilters(defaultHideOnly, EMPTY_STATUSES, 'repo-a::/main')
    ).toBe(false)
    expect(
      isWorkspaceNotificationMutedBySidebarFilters(defaultHideOnly, EMPTY_STATUSES, 'repo-b::/main')
    ).toBe(false)

    const withCliFilter = makeState({ hideCliCreatedWorkspaces: true })
    expect(
      isWorkspaceNotificationMutedBySidebarFilters(withCliFilter, EMPTY_STATUSES, 'repo-a::/main')
    ).toBe(false)
    expect(
      isWorkspaceNotificationMutedBySidebarFilters(withCliFilter, EMPTY_STATUSES, 'repo-b::/main')
    ).toBe(false)
    expect(
      isWorkspaceNotificationMutedBySidebarFilters(withCliFilter, EMPTY_STATUSES, 'repo-a::/cli')
    ).toBe(true)
  })
})
