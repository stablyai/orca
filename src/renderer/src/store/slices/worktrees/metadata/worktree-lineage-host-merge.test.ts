import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DetectedWorktree } from '../../../../../../shared/worktree/types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import { getWorktreeHostId, mergeLineageForHost } from './worktree-lineage-host-merge'

function makeRepo(id: string, hostId?: 'local'): Repo {
  return {
    id,
    path: `/tmp/${id}`,
    displayName: id,
    badgeColor: '#000000',
    addedAt: 1,
    ...(hostId ? { executionHostId: hostId } : {})
  }
}

function makeWorktree(
  id: string,
  repoId: string,
  hostId?: 'local' | 'ssh:remote'
): DetectedWorktree {
  return {
    id,
    repoId,
    path: `/tmp/${id}`,
    head: 'abc',
    branch: 'refs/heads/main',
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
    lastActivityAt: 1,
    ownership: 'orca-managed',
    selectedCheckout: false,
    visible: true,
    ...(hostId ? { hostId } : {})
  }
}

describe('worktree-lineage-host-merge', () => {
  it('preserves first-wins bucket semantics for detected worktrees and merges host lineage accurately', () => {
    const repos = [makeRepo('repo-1', 'local'), makeRepo('repo-2', 'local')]
    const lineage: Record<string, WorktreeLineage> = {
      'repo-1::/tmp/wt-local': {
        worktreeId: 'repo-1::/tmp/wt-local',
        worktreeInstanceId: 'inst-1',
        parentWorktreeId: 'repo-1::/tmp/parent',
        parentWorktreeInstanceId: 'inst-parent',
        origin: 'manual',
        capture: {
          confidence: 'explicit',
          source: 'explicit'
        } as unknown as WorktreeLineage['capture'],
        createdAt: 1
      },
      'repo-remote::/tmp/wt-remote': {
        worktreeId: 'repo-remote::/tmp/wt-remote',
        worktreeInstanceId: 'inst-2',
        parentWorktreeId: 'repo-remote::/tmp/parent',
        parentWorktreeInstanceId: 'inst-parent',
        origin: 'manual',
        capture: {
          confidence: 'explicit',
          source: 'explicit'
        } as unknown as WorktreeLineage['capture'],
        createdAt: 2
      }
    }
    const state = {
      repos,
      settings: {} as never,
      worktreesByRepo: {},
      detectedWorktreesByRepo: {
        'repo-1': {
          repoId: 'repo-1',
          authoritative: true,
          source: 'git' as const,
          worktrees: [
            makeWorktree('repo-1::/tmp/dup', 'repo-1'),
            makeWorktree('repo-1::/tmp/dup', 'repo-1', 'ssh:remote')
          ]
        },
        'repo-remote': {
          repoId: 'repo-remote',
          authoritative: true,
          source: 'git' as const,
          worktrees: [makeWorktree('repo-remote::/tmp/wt-remote', 'repo-remote', 'ssh:remote')]
        }
      },
      worktreeLineageById: lineage
    }

    // First-wins within bucket: first entry lacks hostId, so it falls through to repo host ('local').
    expect(getWorktreeHostId(state, 'repo-1::/tmp/dup')).toBe('local')

    // Local refresh prunes missing local rows while preserving remote host rows.
    const merged = mergeLineageForHost(state, 'local', {})
    expect(Object.keys(merged)).toEqual(['repo-remote::/tmp/wt-remote'])
  })
})
