import { expect, it } from 'vitest'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { indexTaskWorkspaces, linkedTaskWorkspaces } from './task-workspaces'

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

const github = (
  repoId: string,
  slug: string,
  number: number,
  type: 'issue' | 'pr',
  url = `https://github.com/${slug}/${type === 'pr' ? 'pull' : 'issues'}/${number}`
): TaskItem => ({
  key: `${repoId}:${type}:${number}`,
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
    url,
    labels: [],
    updatedAt: '',
    author: null,
    repoId,
    repoName: repoId
  }
})

const gitlab = (
  repoId: string,
  slug: string,
  number: number,
  type: 'issue' | 'mr',
  url = `https://gitlab.com/${slug}/-/${type === 'mr' ? 'merge_requests' : 'issues'}/${number}`
): TaskItem => ({
  key: `${repoId}:${type}:${number}`,
  provider: 'gitlab',
  title: '',
  subtitle: '',
  status: '',
  updatedAt: '',
  source: {
    id: '1',
    type,
    number,
    title: '',
    state: 'opened',
    url,
    labels: [],
    updatedAt: '',
    author: null,
    repoId,
    repoName: repoId
  }
})

const linear = (identifier: string, workspaceId?: string): TaskItem => ({
  key: `${workspaceId ?? 'any'}:${identifier}`,
  provider: 'linear',
  title: '',
  subtitle: '',
  status: '',
  updatedAt: '',
  source: {
    id: '1',
    identifier,
    ...(workspaceId ? { workspaceId } : {}),
    title: '',
    url: `https://linear.app/team/issue/${identifier}`,
    state: { name: 'Todo', type: 'unstarted', color: '#000' },
    team: { id: 't1', name: 'Eng', key: 'ENG' },
    labels: [],
    priority: 0,
    updatedAt: ''
  }
})

const jira = (url: string, key = 'ENG-7'): TaskItem => ({
  key: `${url}:${key}`,
  provider: 'jira',
  title: '',
  subtitle: '',
  status: '',
  updatedAt: '',
  source: {
    id: '1',
    key,
    title: '',
    url,
    project: { id: '1', key: 'ENG', name: 'Engineering' },
    issueType: { id: '1', name: 'Task' },
    status: { id: '1', name: 'To Do', categoryKey: 'new', categoryName: 'To Do' },
    labels: [],
    createdAt: '',
    updatedAt: ''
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
  const workspaceFor = indexTaskWorkspaces(workspaces)
  const opened = (item: TaskItem) => workspaceFor(item)?.worktreeId ?? null

  expect(opened(github('web', 'acme/web', 7, 'issue'))).toBe('web-7')
  expect(opened(github('docs', 'acme/docs', 7, 'issue'))).toBe('docs-7')
  expect(opened(github('web', 'acme/web', 7, 'pr'))).toBe('web-pr-7')
  // Another host's copy of the repository has its own id; the page address still names the task.
  expect(opened(github('web-on-server', 'acme/web', 7, 'pr'))).toBe('web-pr-7')
  // Page address matching is case-insensitive, and falls back to repoId when the listed item has no URL.
  expect(opened(github('web-on-server', 'ACME/WEB', 7, 'pr'))).toBe('web-pr-7')
  expect(opened(github('web', 'acme/web', 7, 'pr', ''))).toBe('web-pr-7')
  expect(opened(github('web', 'someone/fork', 7, 'pr'))).toBeNull()
  expect(opened(github('billing', 'acme/billing', 7, 'issue'))).toBeNull()
})

it('matches GitLab issues and MRs by URL scope or repoId and ignores GitLab todos', () => {
  const workspaces = linkedTaskWorkspaces([
    row('gl-mr-12', 'gl-web', {
      linkedItems: [
        {
          provider: 'gitlab',
          type: 'mr',
          number: 12,
          title: '',
          url: 'https://gitlab.com/Acme/Web/-/merge_requests/12'
        }
      ]
    }),
    row('gl-issue-12', 'gl-web', { linkedGitLabIssue: 12 })
  ])
  const workspaceFor = indexTaskWorkspaces(workspaces)

  expect(workspaceFor(gitlab('gl-other-host', 'acme/web', 12, 'mr'))?.worktreeId).toBe('gl-mr-12')
  expect(workspaceFor(gitlab('gl-web', 'someone/fork', 12, 'mr'))).toBeNull()
  expect(
    workspaceFor(
      gitlab('gl-web', 'acme/web', 12, 'issue', 'https://gitlab.com/acme/web/-/work_items/12')
    )?.worktreeId
  ).toBe('gl-issue-12')
  expect(
    workspaceFor({
      key: 'todo-1',
      provider: 'gitlabTodo',
      title: '',
      subtitle: '',
      status: '',
      updatedAt: '',
      source: {
        id: 1,
        actionName: 'assigned',
        targetUrl: 'https://gitlab.com/acme/web/-/merge_requests/12',
        projectPath: 'acme/web',
        updatedAt: ''
      }
    })
  ).toBeNull()
})

it('scopes Linear issues by workspace id when both sides provide one', () => {
  const workspaces = linkedTaskWorkspaces([
    row('lin-ws-a', 'web', {
      linkedItems: [
        {
          provider: 'linear',
          type: 'issue',
          number: 0,
          title: '',
          linearIdentifier: 'ENG-42',
          linearWorkspaceId: 'ws-a'
        }
      ]
    }),
    row('lin-unscoped', 'web', { linkedLinearIssue: 'ENG-99' })
  ])
  const workspaceFor = indexTaskWorkspaces(workspaces)

  expect(workspaceFor(linear('eng-42', 'ws-a'))?.worktreeId).toBe('lin-ws-a')
  expect(workspaceFor(linear('ENG-42', 'ws-b'))).toBeNull()
  expect(workspaceFor(linear('ENG-42'))?.worktreeId).toBe('lin-ws-a')
  expect(workspaceFor(linear('eng-99', 'ws-b'))?.worktreeId).toBe('lin-unscoped')
})

it('tells apart two Jira sites that use the same key', () => {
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
    }),
    row('unscoped-jira', 'web', {
      linkedItems: [
        {
          provider: 'jira',
          type: 'issue',
          number: 0,
          title: '',
          jiraIdentifier: 'OPS-3'
        }
      ]
    })
  ])
  const workspaceFor = indexTaskWorkspaces(workspaces)

  expect(workspaceFor(jira('https://one.atlassian.net/browse/ENG-7'))?.worktreeId).toBe('one')
  expect(workspaceFor(jira('https://two.atlassian.net/browse/ENG-7'))).toBeNull()
  expect(workspaceFor(jira(''))).toBeNull()
  expect(workspaceFor(jira('https://two.atlassian.net/browse/OPS-3', 'ops-3'))?.worktreeId).toBe(
    'unscoped-jira'
  )
})

it('ranks needs-you over working over idle and preserves earliest workspace on ties across URL and repo matches', () => {
  const workspaces = linkedTaskWorkspaces([
    row('idle-first', 'web', { linkedIssue: 7 }),
    row('working-url', 'web-server', {
      status: 'working',
      linkedItems: [
        {
          provider: 'github',
          type: 'issue',
          number: 7,
          title: '',
          url: 'https://github.com/acme/web/issues/7'
        }
      ]
    }),
    row('needs-you-repo', 'web', {
      status: 'permission',
      linkedIssue: 7
    }),
    row('needs-you-later', 'web', {
      status: 'permission',
      linkedIssue: 7
    })
  ])
  const issue7 = github('web', 'acme/web', 7, 'issue')

  expect(indexTaskWorkspaces(workspaces)(issue7)?.worktreeId).toBe('needs-you-repo')
  expect(indexTaskWorkspaces(workspaces.slice(0, 2))(issue7)?.worktreeId).toBe('working-url')
  // Equal rank: earlier workspace in the list wins even when matched via repo fallback vs URL scope.
  const tied = linkedTaskWorkspaces([
    row('repo-first', 'web', { linkedIssue: 7 }),
    row('url-second', 'web-server', {
      linkedItems: [
        {
          provider: 'github',
          type: 'issue',
          number: 7,
          title: '',
          url: 'https://github.com/acme/web/issues/7'
        }
      ]
    })
  ])
  expect(indexTaskWorkspaces(tied)(issue7)?.worktreeId).toBe('repo-first')
})
