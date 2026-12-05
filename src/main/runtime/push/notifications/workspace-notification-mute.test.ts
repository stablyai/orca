import { describe, expect, it } from 'vitest'
import { isWorkspaceNotificationMuted } from './workspace-notification-mute'
import type { Worktree } from '../../../../shared/worktree/types'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'

function makeWorktree(overrides: Partial<Worktree> & { id: string; repoId: string }): Worktree {
  return {
    path: `/repo/${overrides.id}`,
    branch: 'refs/heads/feature',
    head: 'abc123',
    isMainWorktree: false,
    isBare: false,
    isArchived: false,
    displayName: overrides.id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function makeRepo(id: string): Repo {
  return {
    id,
    path: `/repos/${id}`,
    displayName: id,
    badgeColor: 'auto',
    addedAt: 1
  }
}

describe('isWorkspaceNotificationMuted (STA-21381)', () => {
  it('keeps push notifications for hidden default branches and visible main checkouts after upgrade', () => {
    const repoA = makeRepo('repo-a')
    const repoB = makeRepo('repo-b')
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

    const ui: PersistedUIState = {
      ...getDefaultPersistedState('/tmp').ui,
      hideDefaultBranchWorkspace: true,
      hideCliCreatedWorkspaces: true,
      notificationsMutedByWorktree: {}
    }
    const deps = {
      store: {
        getUI: () => ui,
        getRepo: (repoId: string) => (repoId === 'repo-a' ? repoA : repoB),
        getWorktreeMeta: () => undefined,
        getAllWorktreeLineage: () => ({}),
        getFolderWorkspaces: () => [],
        getSettings: () => ({
          notifications: { ...getDefaultNotificationSettings(), notifyHiddenWorkspaces: false }
        })
      },
      resolvedWorktrees: [mainHidden, featureSibling, cliHidden, singleMainVisible]
    }

    expect(isWorkspaceNotificationMuted(deps, mainHidden.id)).toBe(false)
    expect(isWorkspaceNotificationMuted(deps, singleMainVisible.id)).toBe(false)
    expect(isWorkspaceNotificationMuted(deps, featureSibling.id)).toBe(false)
    // Unrelated mute rules (CLI-created filter and per-worktree mute) still apply.
    expect(isWorkspaceNotificationMuted(deps, cliHidden.id)).toBe(true)

    ui.notificationsMutedByWorktree = { [mainHidden.id]: true }
    expect(isWorkspaceNotificationMuted(deps, mainHidden.id)).toBe(true)
  })
})
