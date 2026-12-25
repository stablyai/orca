import { expect, it } from 'vitest'
import type { JiraIssue } from '../../../../src/shared/jira/jira-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import {
  createGitLabTodoTask,
  createJiraTask,
  createLinearTask
} from '../item-detail/mobile-tasks-item-mapping'
import { fetchJiraTaskIssues } from '../providers/jira/mobile-jira-task-source'
import type { UnvalidatedRpcRequestPort } from '../../transport/rpc/unvalidated-rpc-request-port'
import { forYouSections, itemEntries, mergeWithGitHub, otherSourceItems } from './task-entries'
import { steadyEntries } from './use-steady-entries'

const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString()

const github = (n: number): TaskItem => ({
  key: `github-${n}`,
  provider: 'github',
  title: '',
  subtitle: '',
  status: '',
  updatedAt: day(31),
  source: {
    id: `${n}`,
    type: 'issue',
    number: n,
    title: '',
    state: 'open',
    url: '',
    labels: [],
    createdAt: day(n),
    updatedAt: day(31),
    author: null,
    repoId: 'web',
    repoName: 'web'
  }
})

const linear = (n: number): TaskItem =>
  createLinearTask({
    id: `linear-${n}`,
    identifier: `ENG-${n}`,
    title: '',
    url: '',
    state: { name: '', type: 'unstarted', color: '' },
    team: { id: 't', name: '', key: 'ENG' },
    labels: [],
    priority: 0,
    createdAt: day(n),
    updatedAt: day(31)
  })

const days = (items: TaskItem[]) =>
  items.map((item) => (item.provider === 'linear' ? item.source.identifier : item.key))

it("holds other sources' older rows until GitHub's pages reach them", () => {
  const others = [linear(3), linear(19), linear(11)]
  const first = [20, 18].map(github)
  const second = [...first, ...[12, 10].map(github)]

  const onFirst = days(mergeWithGitHub(first, others, true))
  const onSecond = days(mergeWithGitHub(second, others, true))

  expect(onFirst).toEqual(['github-20', 'ENG-19', 'github-18'])
  expect(onSecond).toEqual([...onFirst, 'github-12', 'ENG-11', 'github-10'])
  expect(days(mergeWithGitHub(second, others, false))).toEqual([...onSecond, 'ENG-3'])
})

it('puts a merge request with several to-dos where it asks most of you', () => {
  // GitLab's target_url anchors a comment's to-do on its note and a failed pipeline's on Pipelines.
  const todo = (id: number, actionName: string, target: number, n: number, suffix = '') =>
    createGitLabTodoTask({
      id,
      actionName,
      targetType: 'MergeRequest',
      targetIid: target,
      targetTitle: `!${target}`,
      targetUrl: `https://gitlab.com/acme/web/-/merge_requests/${target}${suffix}`,
      projectPath: 'acme/web',
      updatedAt: day(n)
    })
  const items = [
    todo(1, 'mentioned', 7, 9, '#note_101'),
    todo(2, 'review_requested', 7, 3),
    todo(3, 'ok_to_merge', 8, 8),
    todo(5, 'ok_to_merge', 9, 7),
    todo(4, 'build_failed', 9, 2, '/pipelines'),
    todo(6, 'review_changes_requested', 10, 1),
    todo(7, 'review_approved', 11, 5),
    todo(8, 'added_approver', 12, 6),
    createGitLabTodoTask({
      id: 9,
      actionName: 'mentioned',
      targetType: 'Issue',
      targetIid: 7,
      targetTitle: '#7',
      targetUrl: 'https://gitlab.com/acme/web/-/issues/7#note_102',
      projectPath: 'acme/web',
      updatedAt: day(4)
    })
  ]
  const rows = forYouSections([{ provider: 'gitlab', query: '', params: {}, items }], '')

  const titles = (section: TaskItem[]) => section.map(({ title }) => title)

  expect({
    review: titles(rows.review),
    mine: titles(rows.mine),
    assigned: titles(rows.assigned)
  }).toEqual({ review: ['!12', '!7'], mine: ['!9', '!10', '!8', '!11'], assigned: ['#7'] })
})

it('keeps late rows out from above what is being read, and still loads below', () => {
  const shown = itemEntries([20, 18, 16].map(github))
  // A slow source's rows, a closed task, and the next page, all at once.
  const next = itemEntries([linear(19), github(20), linear(17), github(16), github(14), linear(13)])
  const steady = steadyEntries(shown, next)
  expect(steady.map(({ key }) => key)).toEqual([
    'github-20',
    'github-16',
    'github-14',
    'linear:workspace:linear-13'
  ])
})

const jiraIssue = (id: string, status: JiraIssue['status'], n = 10): JiraIssue => ({
  id,
  key: `ENG-${id}`,
  siteId: 'site-1',
  title: `Issue ${id}`,
  url: `https://jira.example.com/browse/ENG-${id}`,
  project: { id: 'p1', key: 'ENG', name: 'Engineering' },
  issueType: { id: 't1', name: 'Bug' },
  status,
  labels: [],
  createdAt: day(n),
  updatedAt: day(n)
})

it('shows closed Jira issues from older servers without statusCategory and keeps open ones open', async () => {
  const uncategorizedClosed = jiraIssue('101', {
    id: '5',
    name: 'Resolved',
    categoryKey: 'undefined',
    categoryName: 'No Category'
  })
  const uncategorizedOpen = jiraIssue('102', {
    id: '1',
    name: 'Open',
    categoryKey: 'undefined',
    categoryName: 'No Category'
  })
  const categorizedDone = jiraIssue('103', {
    id: '6',
    name: 'Done',
    categoryKey: 'done',
    categoryName: 'Done'
  })

  const client: UnvalidatedRpcRequestPort = {
    async sendRequest(_method, params) {
      const jql =
        typeof params === 'object' &&
        params !== null &&
        'jql' in params &&
        typeof params.jql === 'string'
          ? params.jql
          : ''
      if (jql.includes('statusCategory')) {
        return {
          id: '1',
          ok: false,
          error: {
            code: 'JIRA_ERROR',
            message:
              "Field 'statusCategory' does not exist or you do not have permission to view it."
          }
        }
      }
      return { id: '2', ok: true, result: [uncategorizedClosed] }
    }
  }

  const { issues } = await fetchJiraTaskIssues(client, {
    query: '',
    filter: 'done',
    siteId: 'site-1'
  })
  expect(issues[0]?.status.categoryKey).toBe('done')

  // Uncategorized cached rows respect their preset stream without misclassifying open issues.
  const cachedDoneStream = {
    provider: 'jira' as const,
    query: '',
    jiraFilter: 'done' as const,
    params: {},
    items: [createJiraTask(uncategorizedClosed)]
  }
  const openStream = {
    provider: 'jira' as const,
    query: '',
    jiraFilter: 'all' as const,
    params: {},
    items: [createJiraTask(uncategorizedOpen)]
  }
  expect(otherSourceItems([cachedDoneStream], 'issues', 'closed').map(({ key }) => key)).toEqual([
    'jira:site-1:101'
  ])
  expect(otherSourceItems([openStream], 'issues', 'open').map(({ key }) => key)).toEqual([
    'jira:site-1:102'
  ])
  expect(otherSourceItems([openStream], 'issues', 'closed')).toEqual([])

  // Typed search can mix open and closed rows, so uncategorized rows stay out of Closed.
  const searchStream = {
    provider: 'jira' as const,
    query: 'auth',
    jiraFilter: 'done' as const,
    params: {},
    items: [createJiraTask(uncategorizedOpen), createJiraTask(categorizedDone)]
  }
  expect(otherSourceItems([searchStream], 'issues', 'closed').map(({ key }) => key)).toEqual([
    'jira:site-1:103'
  ])
  expect(otherSourceItems([searchStream], 'issues', 'open').map(({ key }) => key)).toEqual([
    'jira:site-1:102'
  ])
})
