import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Worktree } from '../../../shared/worktree/types'
import { isWorkspaceNotificationMutedBySidebarFilters } from './hidden-workspace-notification-mute'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 11, 8, 12)

afterEach(() => {
  vi.useRealTimers()
})

const repo: Repo = {
  id: 'repo',
  path: '/repos/repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}

function worktree(id: string, lastActivityAt: number): Worktree {
  return {
    id,
    repoId: repo.id,
    path: `/repos/repo/${id}`,
    head: 'abc1234',
    branch: `refs/heads/${id}`,
    isBare: false,
    isMainWorktree: false,
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt
  }
}

it('keeps notifying a workspace "Hide inactive" hides, so its news can bring it back', () => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  const settings = getDefaultSettings('/home/fixture')
  useAppStore.setState({
    settings: {
      ...settings,
      notifications: { ...settings.notifications, notifyHiddenWorkspaces: false }
    },
    persistedUIReady: true,
    workspaceSessionReady: true,
    repos: [repo],
    worktreesByRepo: { [repo.id]: [worktree('old', NOW - 30 * DAY)] },
    hideInactiveWorkspaces: true,
    inactiveWorkspaceDays: 7
  })

  expect(
    isWorkspaceNotificationMutedBySidebarFilters(
      useAppStore.getState(),
      readRuntimeStatuses(),
      'old'
    )
  ).toBe(false)
})
