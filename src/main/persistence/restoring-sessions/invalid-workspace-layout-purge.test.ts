import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../shared/workspace/identity/floating-workspace-id'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { DetectedWorktree, DetectedWorktreeListResult } from '../../../shared/worktree/types'
import { dropWorkspacesTheListingInvalidates } from './invalid-workspace-layout-purge'

function makeSession(keys: readonly string[]): WorkspaceSessionState {
  return {
    ...getDefaultPersistedState('/tmp').workspaceSession,
    tabsByWorktree: Object.fromEntries(keys.map((key) => [key, []])),
    unifiedTabs: {},
    openFilesByWorktree: {},
    browserTabsByWorktree: {}
  }
}

function makeDetectedWorktree(repoId: string, path: string): DetectedWorktree {
  return {
    id: `${repoId}::${path}`,
    repoId,
    path,
    head: 'abc123',
    branch: 'refs/heads/main',
    isBare: false,
    isMainWorktree: false,
    displayName: path,
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible: true
  }
}

describe('dropWorkspacesTheListingInvalidates', () => {
  it('drops absent git worktrees only on authoritative scans while keeping other repos, folders, floating, and paired hosts', () => {
    const localKeys = [
      'repo-a::/wt/a1',
      'repo-a::/wt/a2',
      'repo-b::/wt/b1',
      'folder:/tmp/f1',
      FLOATING_TERMINAL_WORKTREE_ID
    ]
    const pairedKeys = ['repo-a::/wt/a2']
    const sessions = new Map<ExecutionHostId, WorkspaceSessionState>([
      [LOCAL_EXECUTION_HOST_ID, makeSession(localKeys)],
      ['runtime:peer-1', makeSession(pairedKeys)]
    ])
    const removed: { id: string; hostId: ExecutionHostId }[] = []
    const store = {
      getRepos: () => [
        { id: 'repo-a', kind: 'git' as const, path: '/repos/a' },
        { id: 'repo-b', kind: 'git' as const, path: '/repos/b' }
      ],
      getWorkspaceSession: (hostId?: string | null) =>
        sessions.get(normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID) ??
        makeSession([]),
      getWorkspaceSessionHostIds: () => [...sessions.keys()],
      getAllWorkspaceSessionPartitionIds: () => [...sessions.keys()],
      removeWorkspaceSessionStateForWorktree: (target: { id: string; hostId: ExecutionHostId }) => {
        removed.push(target)
        const current = sessions.get(target.hostId)
        if (current) {
          const nextTabs = { ...current.tabsByWorktree }
          delete nextTabs[target.id]
          sessions.set(target.hostId, { ...current, tabsByWorktree: nextTabs })
        }
      }
    }

    // Non-authoritative scan must never invalidate worktrees of a registered git repo.
    const nonAuthoritative: DetectedWorktreeListResult = {
      repoId: 'repo-a',
      repoKind: 'git',
      authoritative: false,
      source: 'metadata-fallback',
      catalogVersion: { epoch: '1', sequence: 1 },
      worktrees: []
    }
    dropWorkspacesTheListingInvalidates(store, nonAuthoritative)
    expect(removed).toEqual([])

    // Authoritative scan removes only the missing worktree of repo-a on local host.
    const authoritative: DetectedWorktreeListResult = {
      repoId: 'repo-a',
      repoKind: 'git',
      authoritative: true,
      source: 'git',
      catalogVersion: { epoch: '1', sequence: 2 },
      worktrees: [makeDetectedWorktree('repo-a', '/wt/a1')]
    }
    dropWorkspacesTheListingInvalidates(store, authoritative)
    expect(removed).toEqual([{ id: 'repo-a::/wt/a2', hostId: LOCAL_EXECUTION_HOST_ID }])

    // Re-running after removal sees the updated session without re-removing a2.
    dropWorkspacesTheListingInvalidates(store, {
      ...authoritative,
      catalogVersion: { epoch: '1', sequence: 3 }
    })
    expect(removed).toEqual([{ id: 'repo-a::/wt/a2', hostId: LOCAL_EXECUTION_HOST_ID }])
    expect(sessions.get('runtime:peer-1')?.tabsByWorktree['repo-a::/wt/a2']).toBeDefined()
  })
})
