import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createGitHubTask,
  createGitLabTask,
  createJiraTask,
  createLinearTask
} from '../item-detail/mobile-tasks-item-mapping'
import type { TaskItem, TaskListEntry } from '../mobile-tasks-project-workspace-types'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { TaskSort } from '../mobile-tasks-view-state-types'
import type { TaskStreamRows } from '../task-list/use-task-streams'
import { useMobileTasksPickerProjection } from './use-mobile-tasks-picker-projection'

vi.mock('react-native', () => ({
  StyleSheet: { create: <T,>(styles: T) => styles },
  View: 'View',
  useColorScheme: () => 'dark'
}))

type PickerModel = Parameters<typeof useMobileTasksPickerProjection>[0]

const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString()

const ALPHA_REPO: RepoSummary = { id: 'repo-alpha', displayName: 'alpha', path: '/r/alpha' }
const ZETA_REPO: RepoSummary = { id: 'repo-zeta', displayName: 'zeta', path: '/r/zeta' }
const INFRA_REPO: RepoSummary = { id: 'repo-infra', displayName: 'infra', path: '/r/infra' }
const SHARED_GH_REPO: RepoSummary = { id: 'repo-web', displayName: 'Web', path: '/r/web' }

const githubIssue = (repo: RepoSummary, number: number, createdDay: number) =>
  createGitHubTask(repo, {
    id: `${repo.id}:${number}`,
    type: 'issue',
    number,
    title: `${repo.displayName} #${number}`,
    state: 'open',
    url: `https://github.com/acme/${repo.displayName}/issues/${number}`,
    labels: [],
    createdAt: day(createdDay),
    updatedAt: day(31),
    author: null
  })

const gitlabIssue = (repo: RepoSummary, number: number, createdDay: number) =>
  createGitLabTask(repo, {
    id: `${repo.id}:${number}`,
    type: 'issue',
    number,
    title: `${repo.displayName} #${number}`,
    state: 'opened',
    url: `https://gitlab.com/acme/${repo.displayName}/-/issues/${number}`,
    labels: [],
    createdAt: day(createdDay),
    updatedAt: day(31),
    author: null
  })

const linearIssue = (
  teamId: string,
  teamName: string,
  identifier: string,
  createdDay: number
): TaskItem =>
  createLinearTask({
    id: identifier,
    identifier,
    title: identifier,
    url: `https://linear.app/acme/issue/${identifier}`,
    state: { name: 'Todo', type: 'unstarted', color: '#999' },
    team: { id: teamId, name: teamName, key: 'ENG' },
    labels: [],
    priority: 0,
    createdAt: day(createdDay),
    updatedAt: day(31)
  })

const jiraIssue = (
  projectId: string,
  projectName: string,
  key: string,
  createdDay: number,
  siteId?: string
) =>
  createJiraTask({
    id: key,
    key,
    title: key,
    url: `https://acme.atlassian.net/browse/${key}`,
    status: { id: 'status-todo', name: 'To Do', categoryKey: 'new', categoryName: 'To Do' },
    project: { id: projectId, key: 'CORE', name: projectName },
    issueType: { id: 'type-task', name: 'Task' },
    labels: [],
    ...(siteId ? { siteId } : {}),
    createdAt: day(createdDay),
    updatedAt: day(31)
  })

let root: ReactTestRenderer | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
})

function projectDisplayedEntries(input: {
  taskSort: TaskSort
  githubItems: Extract<TaskItem, { provider: 'github' }>[]
  githubLastPage: Extract<TaskItem, { provider: 'github' }>[]
  githubPerRepoLimit: number
  githubHasMorePages: boolean
  streamRows: TaskStreamRows[]
  repos: RepoSummary[]
}): TaskListEntry[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of DetailCommentRenderersModel read by useMobileTasksPickerProjection.
  const model = {
    createRepoId: '',
    createSource: 'github',
    createTeamId: '',
    githubProjectAvailableSummaryFields: [],
    githubProjectSortOverride: null,
    githubProjectSummaryFields: [],
    githubProjectTable: null,
    githubProjectViews: [],
    githubRepoSources: {},
    hostedRepos: input.repos,
    items: input.githubItems,
    jiraConnection: { sites: [] },
    linearTeams: [],
    pendingGitHubProjectViewSelection: null,
    provider: 'github',
    githubHasMorePages: input.githubHasMorePages,
    githubPages: [input.githubLastPage],
    githubPerRepoLimit: input.githubPerRepoLimit,
    reposById: new Map(input.repos.map((repo) => [repo.id, repo])),
    selectedHostedRepos: input.repos,
    effectiveRepoIds: new Set<string>(),
    repoHostLabels: null,
    searchText: '',
    shownSources: ['github', 'linear', 'jira', 'gitlab'],
    streamRows: input.streamRows,
    taskSort: input.taskSort,
    taskState: 'open',
    tasksView: 'issues',
    workspaceRepos: input.repos
  } as unknown as PickerModel
  let displayedEntries: TaskListEntry[] = []
  function Harness() {
    displayedEntries = useMobileTasksPickerProjection(model).displayedEntries
    return null
  }
  act(() => {
    root = create(<Harness />)
  })
  return displayedEntries
}

describe('useMobileTasksPickerProjection displayedEntries', () => {
  it('shows every loaded GitHub project and Linear, Jira, and GitLab groups under Repository sort while GitHub has more pages', () => {
    const alpha20 = githubIssue(ALPHA_REPO, 20, 20)
    const alpha18 = githubIssue(ALPHA_REPO, 18, 18)
    const zeta5 = githubIssue(ZETA_REPO, 5, 5)
    const sharedGh = githubIssue(SHARED_GH_REPO, 9, 9)
    const linearBeta = linearIssue('team-beta', 'Beta', 'ENG-12', 12)
    const sharedLinear = linearIssue('team-web', 'Web', 'WEB-3', 3)
    const jiraCore = jiraIssue('10000', 'Core', 'CORE-7', 7, 'site-a')
    const jiraOtherSite = jiraIssue('10000', 'Ops', 'OPS-2', 2, 'site-b')
    const gitlabInfra = gitlabIssue(INFRA_REPO, 4, 4)

    const githubItems = [alpha20, alpha18, zeta5, sharedGh]
    const entries = projectDisplayedEntries({
      taskSort: 'repository',
      githubItems,
      githubLastPage: githubItems,
      githubPerRepoLimit: 2,
      githubHasMorePages: true,
      streamRows: [
        { provider: 'linear', query: '', params: {}, items: [linearBeta, sharedLinear] },
        { provider: 'jira', query: '', params: {}, items: [jiraCore, jiraOtherSite] },
        { provider: 'gitlab', query: '', params: {}, items: [gitlabInfra] }
      ],
      repos: [ALPHA_REPO, ZETA_REPO, INFRA_REPO, SHARED_GH_REPO]
    })

    expect(entries.map((entry) => entry.key)).toEqual([
      'section:repo-alpha',
      'github:repo-alpha:issue:20',
      'github:repo-alpha:issue:18',
      'section:team-beta',
      'linear:workspace:ENG-12',
      'section:site-a:10000',
      'jira:site-a:CORE-7',
      'section:repo-infra',
      'gitlab:repo-infra:issue:4',
      'section:site-b:10000',
      'jira:site-b:OPS-2',
      'section:repo-web',
      'github:repo-web:issue:9',
      'section:team-web',
      'linear:workspace:WEB-3',
      'section:repo-zeta',
      'github:repo-zeta:issue:5'
    ])
  })
})
