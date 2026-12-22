import { expect, it } from 'vitest'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { linkedTaskWorkspaces, workspaceForTask } from './task-workspaces'

const row = (worktreeId: string, repoId: string, more: Partial<Worktree>): Worktree => ({
  worktreeId,
  repoId,
  repo: repoId,
  branch: 'main',
  displayName: worktreeId,
  path: `/w/${worktreeId}`,
  liveTerminalCount: 0,
  hasAttachedPty: false,
  unread: false,
  isPinned: false,
  linkedPR: null,
  ...more
})

const github = (repoId: string, slug: string, number: number, type: 'issue' | 'pr'): TaskItem => ({
  key: `${repoId}:${number}`,
  provider: 'github',
  title: '',
  subtitle: '',
  status: '',
  updatedAt: '',
  source: {
    id: '1',
    type,
    number,
    title: '',
    state: 'open',
    url: `https://github.com/${slug}/${type === 'pr' ? 'pull' : 'issues'}/${number}`,
    labels: [],
    updatedAt: '',
    author: null,
    repoId,
    repoName: repoId
  }
})

it('opens the workspace of the same task, never of the same number elsewhere', () => {
  const workspaces = linkedTaskWorkspaces([
    row('docs-7', 'docs', { linkedIssue: 7 }),
    row('web-7', 'web', { linkedIssue: 7 }),
    row('web-pr-7', 'web', {
      linkedPR: { number: 7, state: 'open', url: 'https://github.com/acme/web/pull/7' }
    })
  ])
  const opened = (item: TaskItem) => workspaceForTask(item, workspaces)?.worktreeId ?? null

  expect(opened(github('web', 'acme/web', 7, 'issue'))).toBe('web-7')
  expect(opened(github('docs', 'acme/docs', 7, 'issue'))).toBe('docs-7')
  expect(opened(github('web', 'acme/web', 7, 'pr'))).toBe('web-pr-7')
  // Another host's copy of the repository has its own id; the page address still names the task.
  expect(opened(github('web-on-server', 'acme/web', 7, 'pr'))).toBe('web-pr-7')
  expect(opened(github('web', 'someone/fork', 7, 'pr'))).toBeNull()
  expect(opened(github('billing', 'acme/billing', 7, 'issue'))).toBeNull()
})

it('tells apart two Jira sites that use the same key', () => {
  const jira = (site: string): TaskItem => ({
    key: site,
    provider: 'jira',
    title: '',
    subtitle: '',
    status: '',
    updatedAt: '',
    source: {
      id: '1',
      key: 'ENG-7',
      title: '',
      url: `https://${site}.atlassian.net/browse/ENG-7`,
      project: { id: '1', key: 'ENG', name: 'Engineering' },
      issueType: { id: '1', name: 'Task' },
      status: { id: '1', name: 'To Do', categoryKey: 'new', categoryName: 'To Do' },
      labels: [],
      createdAt: '',
      updatedAt: ''
    }
  })
  const workspaces = linkedTaskWorkspaces([
    row('one', 'web', {
      linkedItems: [
        {
          provider: 'jira',
          type: 'issue',
          number: 0,
          title: '',
          url: 'https://one.atlassian.net/browse/ENG-7',
          jiraIdentifier: 'ENG-7'
        }
      ]
    })
  ])

  expect(workspaceForTask(jira('one'), workspaces)?.worktreeId).toBe('one')
  expect(workspaceForTask(jira('two'), workspaces)).toBeNull()
})
