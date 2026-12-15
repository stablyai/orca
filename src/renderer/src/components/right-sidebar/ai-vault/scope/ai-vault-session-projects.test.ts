import { describe, expect, it } from 'vitest'

import { aiVaultSessionAt } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { composeWorktreeId } from '../../../../../../shared/worktree/id'
import { makeWorktree } from '../../../../store/slices/worktrees/worktree.test-fixture'
import { buildAiVaultSessionProjectById } from './ai-vault-session-projects'

describe('buildAiVaultSessionProjectById task folder root', () => {
  it('attributes a session started at the task folder root to the workspace project', () => {
    const projects = buildAiVaultSessionProjectById({
      repos: [],
      worktrees: [
        makeWorktree({
          id: composeWorktreeId('repo-1', '/work/task/repo'),
          repoId: 'repo-1',
          path: '/work/task/repo',
          taskFolderRoot: '/work/task'
        })
      ],
      projectHostSetupProjection: { projects: [], setups: [] },
      sessions: [aiVaultSessionAt('/work/task')]
    })

    expect(projects.get('/work/task')).toMatchObject({ kind: 'repo', key: 'repo:repo-1' })
  })
})

describe('buildAiVaultSessionProjectById prior worktree paths', () => {
  it('attributes sessions from before a folder move to the same project, without overriding a live worktree', () => {
    const moved = makeWorktree({
      id: composeWorktreeId('repo-1', '/work/new/repo'),
      repoId: 'repo-1',
      path: '/work/new/repo',
      priorWorktreeIds: [composeWorktreeId('repo-1', '/work/old/repo')]
    })
    const projects = buildAiVaultSessionProjectById({
      repos: [],
      worktrees: [moved],
      projectHostSetupProjection: { projects: [], setups: [] },
      sessions: [
        aiVaultSessionAt('/work/new/repo'),
        aiVaultSessionAt('/work/old/repo'),
        aiVaultSessionAt('/work/old/repo/sub')
      ]
    })

    for (const path of ['/work/new/repo', '/work/old/repo', '/work/old/repo/sub']) {
      expect(projects.get(path)).toMatchObject({ kind: 'repo', key: 'repo:repo-1' })
    }

    const relived = buildAiVaultSessionProjectById({
      repos: [],
      worktrees: [
        moved,
        makeWorktree({
          id: composeWorktreeId('repo-2', '/work/old/repo'),
          repoId: 'repo-2',
          path: '/work/old/repo'
        })
      ],
      projectHostSetupProjection: { projects: [], setups: [] },
      sessions: [aiVaultSessionAt('/work/old/repo')]
    })

    expect(relived.get('/work/old/repo')).toMatchObject({ kind: 'repo', key: 'repo:repo-2' })
  })
})
