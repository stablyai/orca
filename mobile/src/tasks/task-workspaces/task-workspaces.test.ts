import { expect, it } from 'vitest'
import { deriveGitRemoteIdentity } from '../../../../src/shared/git/remotes/git-remote-identity'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { indexTaskWorkspaces, type TaskWorkspace } from './task-workspaces'

function issue(owner: string): TaskItem {
  return {
    key: owner,
    provider: 'github',
    title: 'Crash',
    subtitle: '',
    status: 'open',
    updatedAt: '',
    source: {
      id: owner,
      type: 'issue',
      number: 7,
      title: 'Crash',
      state: 'open',
      url: `https://github.com/${owner}/lib/issues/7`,
      labels: [],
      updatedAt: '',
      author: null,
      repoId: 'checkout',
      repoName: 'lib'
    }
  }
}

it('keeps a saved fork issue separate from the same number after switching to the parent', () => {
  const fork = { owner: 'fork', repo: 'lib' }
  const parent = { owner: 'parent', repo: 'lib' }
  const repo = {
    id: 'checkout',
    gitRemoteIdentity: deriveGitRemoteIdentity('origin\thttps://github.com/fork/lib.git (fetch)\n')
  }
  const workspace: TaskWorkspace = {
    worktreeId: 'work',
    repoId: repo.id,
    name: 'Crash',
    project: 'lib',
    agent: null,
    agentType: null,
    attachments: [
      {
        provider: 'github',
        type: 'issue',
        number: 7,
        taskSourceContext: {
          kind: 'task-source',
          provider: 'github',
          projectId: 'github:fork/lib',
          hostId: 'local',
          projectHostSetupId: 'checkout',
          repoId: repo.id,
          providerIdentity: { provider: 'github', owner: 'fork', repo: 'lib', host: 'github.com' },
          accountLabel: null
        }
      }
    ]
  }
  const find = indexTaskWorkspaces([workspace], new Map([[repo.id, repo]]), {
    checkout: { issues: parent, prs: fork, originCandidate: fork, upstreamCandidate: parent }
  })
  expect(find(issue('parent'))).toBeNull()
  expect(find(issue('fork'))?.worktreeId).toBe('work')
})
