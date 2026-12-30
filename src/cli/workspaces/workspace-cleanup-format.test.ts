import { describe, expect, it } from 'vitest'
import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupRun
} from '#shared/workspace-cleanup/workspace-cleanup-run'
import {
  formatWorkspaceCleanupPreview,
  formatWorkspaceCleanupRun
} from './workspace-cleanup-format'

describe('workspace cleanup CLI formatting for multi-repo folder workspaces', () => {
  it('shows removable folder-project rows, hides unwatched project roots, and prints blocking repos and stray root files', () => {
    const preview: WorkspaceCleanupPreview = {
      evaluatedAt: 1_800_000_000_000,
      rows: [
        {
          worktreeId: 'folder-1::/proj',
          repoId: 'folder-1',
          repoName: 'Multi-Repo Folder',
          displayName: 'Multi-Repo Folder',
          branch: '',
          path: '/proj',
          evaluation: { action: 'keep', cause: 'not-removable' }
        },
        {
          worktreeId: 'folder-1::/proj::workspace:11111111-1111-4111-8111-111111111111',
          repoId: 'folder-1',
          repoName: 'Multi-Repo Folder',
          displayName: 'task-merged',
          branch: 'feat/done',
          path: '/workspaces/task-merged',
          evaluation: { action: 'delete', reason: 'merged' }
        },
        {
          worktreeId: 'folder-1::/proj::workspace:22222222-2222-4222-8222-222222222222',
          repoId: 'folder-1',
          repoName: 'Multi-Repo Folder',
          displayName: 'task-blocked',
          branch: 'feat/wip',
          path: '/workspaces/task-blocked',
          blockingRepos: ['repo-b'],
          evaluation: { action: 'keep', cause: 'uncommitted-changes', reason: 'merged' }
        },
        {
          worktreeId: 'folder-1::/proj::workspace:33333333-3333-4333-8333-333333333333',
          repoId: 'folder-1',
          repoName: 'Multi-Repo Folder',
          displayName: 'task-unmerged',
          branch: 'feat/partial',
          path: '/workspaces/task-unmerged',
          blockingRepos: ['repo-b'],
          evaluation: { action: 'keep', cause: 'unmerged-changes', reason: 'merged' }
        },
        {
          worktreeId: 'folder-1::/proj::workspace:44444444-4444-4444-8444-444444444444',
          repoId: 'folder-1',
          repoName: 'Multi-Repo Folder',
          displayName: 'task-stray',
          branch: 'feat/stray',
          path: '/workspaces/task-stray',
          extraRootFiles: { count: 1, samplePaths: ['notes.txt'], complete: true },
          evaluation: { action: 'keep', cause: 'extra-root-files', reason: 'merged' }
        }
      ]
    }

    const out = formatWorkspaceCleanupPreview(preview)
    expect(out).toContain('Would remove 1, keep 3.')
    expect(out).not.toContain('main workspace or folder project')
    expect(out).toContain('task-merged')
    expect(out).toContain('uncommitted changes: repo-b (merged)')
    expect(out).toContain('unmerged changes: repo-b (merged)')
    expect(out).toContain('extra files in workspace root: notes.txt (merged)')
  })

  it('includes blocking repos and stray root files in cleanup run output', () => {
    const run: WorkspaceCleanupRun = {
      id: 'run-1',
      trigger: 'cli',
      startedAt: 1_800_000_000_000,
      finishedAt: 1_800_000_001_000,
      counts: { removed: 0, archived: 0, kept: 2, failed: 0 },
      freedBytes: 0,
      rows: [
        {
          worktreeId: 'folder-1::/proj::workspace:22222222-2222-4222-8222-222222222222',
          repoId: 'folder-1',
          repoName: 'Multi-Repo Folder',
          displayName: 'task-blocked',
          branch: 'feat/wip',
          path: '/workspaces/task-blocked',
          outcome: 'kept',
          keepCause: 'unpushed-commits',
          reason: 'merged',
          blockingRepos: ['repo-b']
        },
        {
          worktreeId: 'folder-1::/proj::workspace:44444444-4444-4444-8444-444444444444',
          repoId: 'folder-1',
          repoName: 'Multi-Repo Folder',
          displayName: 'task-stray',
          branch: 'feat/stray',
          path: '/workspaces/task-stray',
          outcome: 'kept',
          keepCause: 'extra-root-files',
          reason: 'merged',
          keptOnRecheck: true,
          extraRootFiles: { count: 1, samplePaths: ['notes.txt'], complete: true }
        }
      ]
    }

    const out = formatWorkspaceCleanupRun(run)
    expect(out).toContain('unpushed commits: repo-b (merged)')
    expect(out).toContain('extra files in workspace root: notes.txt (merged); found on re-check')
  })

  it('shows blocking repositories alongside capped ignored-file samples in preview and run output', () => {
    const ignoredFiles = {
      count: 4,
      samplePaths: ['repo-a/.env', 'repo-a/.env.local', 'repo-a/cache.tmp'],
      complete: true
    }
    const preview: WorkspaceCleanupPreview = {
      evaluatedAt: 1_800_000_000_000,
      rows: [
        {
          worktreeId: 'folder-1::/proj::workspace:55555555-5555-4555-8555-555555555555',
          repoId: 'folder-1',
          repoName: 'Multi-Repo Folder',
          displayName: 'task-ignored',
          branch: 'feat/ignored',
          path: '/workspaces/task-ignored',
          blockingRepos: ['repo-a', 'repo-b'],
          ignoredFiles,
          evaluation: { action: 'keep', cause: 'ignored-files', reason: 'merged' }
        }
      ]
    }
    const run: WorkspaceCleanupRun = {
      id: 'run-ignored',
      trigger: 'cli',
      startedAt: 1_800_000_000_000,
      finishedAt: 1_800_000_001_000,
      counts: { removed: 0, archived: 0, kept: 1, failed: 0 },
      freedBytes: 0,
      rows: [
        {
          worktreeId: 'folder-1::/proj::workspace:55555555-5555-4555-8555-555555555555',
          repoId: 'folder-1',
          repoName: 'Multi-Repo Folder',
          displayName: 'task-ignored',
          branch: 'feat/ignored',
          path: '/workspaces/task-ignored',
          outcome: 'kept',
          keepCause: 'ignored-files',
          reason: 'merged',
          blockingRepos: ['repo-a', 'repo-b'],
          ignoredFiles
        }
      ]
    }

    const previewOut = formatWorkspaceCleanupPreview(preview)
    expect(previewOut).toContain('repo-a, repo-b')
    expect(previewOut).toContain('repo-a/.env, repo-a/.env.local, repo-a/cache.tmp +1')

    const runOut = formatWorkspaceCleanupRun(run)
    expect(runOut).toContain('repo-a, repo-b')
    expect(runOut).toContain('repo-a/.env, repo-a/.env.local, repo-a/cache.tmp +1')
  })
})
