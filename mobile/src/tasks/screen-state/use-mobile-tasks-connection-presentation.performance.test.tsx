// Perf contracts for STA-32826 (regression from #77901) and STA-32888 (regression from #78034):
// loading additional GitHub pages, refreshing, painting saved results on the same filter, or
// receiving Linear/Jira/GitLab batches while GitHub loads must not trigger extra screen renders
// in useMobileTasksConnectionPresentation.
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaskItem, TaskListEntry } from '../mobile-tasks-project-workspace-types'
import type { TaskWorkspacesModel } from '../task-workspaces/use-task-workspaces'
import type { TaskStreamRows } from '../task-list/use-task-streams'
import {
  createGitHubTask,
  createGitLabTask,
  createJiraTask,
  createLinearTask
} from '../item-detail/mobile-tasks-item-mapping'
import { itemEntries, mergeWithGitHub, otherSourceItems } from '../task-list/task-entries'
import {
  useMobileTasksConnectionPresentation,
  type ConnectionPresentationModel
} from './use-mobile-tasks-connection-presentation'

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'Animated.View' },
  Easing: { bezier: () => () => 0 }
}))
vi.mock('../../components/feedback/MobileStateView', () => ({
  MobileStateView: (props: Record<string, unknown>) => createElement('MobileStateView', props),
  MobileLoadErrorState: (props: Record<string, unknown>) =>
    createElement('MobileLoadErrorState', props),
  MobileNoMatchState: (props: Record<string, unknown>) =>
    createElement('MobileNoMatchState', props),
  MobileOfflineState: (props: Record<string, unknown>) => createElement('MobileOfflineState', props)
}))
vi.mock('../../components/host-connection/HostOfflineBanner', () => ({
  HostOfflineBanner: (props: Record<string, unknown>) => createElement('HostOfflineBanner', props),
  useHostOfflineBanner: () => null
}))
vi.mock('../../host-update-notice/HostUpdateNotice', () => ({
  HostUpdateNotice: (props: Record<string, unknown>) => createElement('HostUpdateNotice', props)
}))
vi.mock('../../transport/connection/host-client-hooks', () => ({
  useForceReconnect: () => null
}))
vi.mock('../../host-descriptors/use-host-display', () => ({
  useHostDisplay: () => ({ title: 'Host' })
}))
vi.mock('../../host-catalog/use-host-profile', () => ({
  useHostProfile: () => null
}))
vi.mock('lucide-react-native', () => ({
  Inbox: ({ children }: { children?: ReactNode }) => createElement('Inbox', null, children)
}))

const REPO = { id: 'repo-1', displayName: 'orca', path: '/src/orca', kind: 'git' as const }
const REPOS_BY_ID = new Map([[REPO.id, REPO]])

function githubIssue(number: number): Extract<TaskItem, { provider: 'github' }> {
  return createGitHubTask(REPO, {
    id: `gh-issue-open-${number}`,
    type: 'issue',
    number,
    title: `GitHub issue #${number}`,
    state: 'open',
    url: `https://github.com/acme/orca/issues/${number}`,
    labels: [],
    createdAt: `2026-12-${String(10 + (number % 18)).padStart(2, '0')}T00:00:00Z`,
    updatedAt: `2026-12-${String(10 + (number % 18)).padStart(2, '0')}T00:00:00Z`,
    author: 'alice'
  })
}

function linearIssue(id: string, createdAt: string): TaskItem {
  return createLinearTask({
    id,
    identifier: `STA-${id}`,
    title: `Linear ${id}`,
    url: `https://linear.app/stably/issue/STA-${id}`,
    state: { name: 'Todo', type: 'unstarted', color: '#fff' },
    team: { id: 'team-1', name: 'Stably', key: 'STA' },
    labels: [],
    priority: 1,
    createdAt,
    updatedAt: createdAt
  })
}

function jiraIssue(key: string, createdAt: string): TaskItem {
  return createJiraTask({
    id: key,
    key,
    title: `Jira ${key}`,
    url: `https://acme.atlassian.net/browse/${key}`,
    siteId: 'site-1',
    siteName: 'Acme',
    project: { id: 'proj-1', key: 'ACME', name: 'Acme' },
    issueType: { id: 'type-1', name: 'Task' },
    status: {
      id: 'status-todo',
      name: 'To Do',
      categoryKey: 'new',
      categoryName: 'To Do'
    },
    labels: [],
    createdAt,
    updatedAt: createdAt
  })
}

function gitlabIssue(number: number, createdAt: string): TaskItem {
  return createGitLabTask(REPO, {
    id: `gl-issue-${number}`,
    type: 'issue',
    number,
    title: `GitLab issue #${number}`,
    state: 'opened',
    url: `https://gitlab.com/acme/orca/-/issues/${number}`,
    labels: [],
    createdAt,
    updatedAt: createdAt,
    author: 'bob'
  })
}

type ModelOverrides = {
  githubPages: Extract<TaskItem, { provider: 'github' }>[][]
  streamRows?: TaskStreamRows[]
  appliedQuery?: string
  loading?: boolean
  taskListSettled?: boolean
  githubHasMorePages?: boolean
}

function buildModel(overrides: ModelOverrides): TaskWorkspacesModel {
  const items = overrides.githubPages.flat()
  const streamRows = overrides.streamRows ?? []
  const githubHasMorePages = overrides.githubHasMorePages ?? true
  const others = otherSourceItems(streamRows, 'issues', 'open')
  const displayedEntries: TaskListEntry[] = itemEntries(
    mergeWithGitHub(items, others, githubHasMorePages)
  )
  const appliedQuery = overrides.appliedQuery ?? 'is:issue is:open'
  const raw = {
    hostId: 'host-1',
    client: {},
    appliedGithubProjectSearch: undefined,
    connState: 'connected',
    githubKind: 'issues',
    githubMode: 'items',
    githubProjectSearch: '',
    lastConnectedAt: 1,
    provider: 'github',
    query: appliedQuery,
    appliedQuery,
    reconnectAttempts: 0,
    relayRecovery: { kind: 'idle' as const },
    taskState: 'open',
    taskSort: 'updated',
    tasksView: 'issues',
    listsGitHub: true,
    selectedRepoIds: new Set<string>(),
    reposById: REPOS_BY_ID,
    items,
    githubPages: overrides.githubPages,
    streamRows,
    displayedEntries,
    loading: overrides.loading ?? false,
    revalidating: false,
    taskListSettled: overrides.taskListSettled ?? true,
    streamsSettled: true,
    streamsReading: false,
    tasksSupported: true,
    tasksUnsupported: false,
    taskStateHydrated: true,
    error: '',
    streamNotice: '',
    githubCanShowPagination: true,
    githubCanRetryPage: false,
    githubHasMorePages,
    githubSourceErrors: [],
    githubSourceFallbacks: [],
    linearIssuesForView: [],
    refreshTasks: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness supplies the TaskWorkspacesModel slice consumed by useMobileTasksConnectionPresentation.
  return raw as unknown as TaskWorkspacesModel
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  const shown = tree
  tree = null
  if (shown) {
    act(() => shown.unmount())
  }
})

describe('useMobileTasksConnectionPresentation render budget', () => {
  it('renders once per GitHub page load, refresh, and initial paint on the same filter', () => {
    let renders = 0
    let latest!: ConnectionPresentationModel

    function Screen({ overrides }: { overrides: ModelOverrides }) {
      renders += 1
      latest = useMobileTasksConnectionPresentation(buildModel(overrides))
      return null
    }

    // Mount waiting for the first page (empty githubPages, loading=true).
    act(() => {
      tree = create(
        createElement(Screen, {
          overrides: { githubPages: [], loading: true, taskListSettled: false }
        })
      )
    })
    expect(renders).toBe(1)

    // Initial page / saved results paint arrives on the same filter: 1 render.
    renders = 0
    const pages: Extract<TaskItem, { provider: 'github' }>[][] = [[githubIssue(1)]]
    act(() => {
      tree!.update(
        createElement(Screen, {
          overrides: { githubPages: [...pages], loading: false, taskListSettled: true }
        })
      )
    })
    const initialPaintRenders = renders
    expect(latest.displayedEntries).toHaveLength(1)

    // 10 subsequent loadMore page arrivals on the same filter: 10 renders (0 extra renders).
    renders = 0
    for (let page = 2; page <= 11; page += 1) {
      pages.push([githubIssue(page)])
      act(() => {
        tree!.update(
          createElement(Screen, {
            overrides: { githubPages: [...pages], loading: false, taskListSettled: true }
          })
        )
      })
    }
    const loadMoreRenders = renders
    expect(latest.displayedEntries).toHaveLength(11)

    // Same-filter refresh replacing page 1: 1 render for loading=true, 1 render for fresh pages.
    renders = 0
    act(() => {
      tree!.update(
        createElement(Screen, {
          overrides: { githubPages: [...pages], loading: true, taskListSettled: true }
        })
      )
    })
    act(() => {
      tree!.update(
        createElement(Screen, {
          overrides: {
            githubPages: [[githubIssue(101)], ...pages.slice(1)],
            loading: false,
            taskListSettled: true
          }
        })
      )
    })
    const refreshRenders = renders
    expect(latest.loading).toBe(false)
    expect(latest.displayedEntries).toHaveLength(11)

    expect({
      initialPaintRenders,
      loadMoreRenders,
      refreshRenders
    }).toEqual({
      initialPaintRenders: 1,
      loadMoreRenders: 10,
      refreshRenders: 2
    })
  })

  it('renders once per Linear, Jira, or GitLab batch while GitHub loads and keeps shown rows after GitHub settles', () => {
    let renders = 0
    let latest!: ConnectionPresentationModel

    function Screen({ overrides }: { overrides: ModelOverrides }) {
      renders += 1
      latest = useMobileTasksConnectionPresentation(buildModel(overrides))
      return null
    }

    const lNew = linearIssue('101', '2026-12-25T00:00:00Z')
    const lOld = linearIssue('102', '2026-01-05T00:00:00Z')
    const lExtra = linearIssue('103', '2026-01-04T00:00:00Z')
    const jOld = jiraIssue('ACME-50', '2026-01-03T00:00:00Z')
    const glOld = gitlabIssue(77, '2026-01-02T00:00:00Z')
    const gh9 = githubIssue(9)
    const gh8 = githubIssue(8)

    // Mount while GitHub is loading and no non-GitHub batches have arrived yet.
    act(() => {
      tree = create(
        createElement(Screen, {
          overrides: { githubPages: [], streamRows: [], loading: true, taskListSettled: false }
        })
      )
    })
    expect(renders).toBe(1)

    // 4 non-GitHub batches arrive while GitHub is still loading: each must take exactly 1 render.
    const batches: TaskStreamRows[][] = [
      [{ provider: 'linear', query: '', params: {}, items: [lNew, lOld] }],
      [
        { provider: 'linear', query: '', params: {}, items: [lNew, lOld] },
        { provider: 'jira', query: '', params: {}, items: [jOld] }
      ],
      [
        { provider: 'linear', query: '', params: {}, items: [lNew, lOld] },
        { provider: 'jira', query: '', params: {}, items: [jOld] },
        { provider: 'gitlab', query: '', params: {}, items: [glOld] }
      ],
      [
        { provider: 'linear', query: '', params: {}, items: [lNew, lOld, lExtra] },
        { provider: 'jira', query: '', params: {}, items: [jOld] },
        { provider: 'gitlab', query: '', params: {}, items: [glOld] }
      ]
    ]
    renders = 0
    for (const streamRows of batches) {
      act(() => {
        tree!.update(
          createElement(Screen, {
            overrides: { githubPages: [], streamRows, loading: true, taskListSettled: false }
          })
        )
      })
    }
    const pendingBatchRenders = renders
    expect(latest.displayedEntries.map((entry) => entry.key)).toEqual([
      lNew.key,
      lOld.key,
      lExtra.key,
      jOld.key,
      glOld.key
    ])

    // GitHub page 1 settles with more pages to come: 1 render and all previously shown rows stay visible.
    const allStreamRows = batches.at(-1)!
    renders = 0
    act(() => {
      tree!.update(
        createElement(Screen, {
          overrides: {
            githubPages: [[gh9, gh8]],
            streamRows: allStreamRows,
            loading: false,
            taskListSettled: true,
            githubHasMorePages: true
          }
        })
      )
    })
    const githubSettleRenders = renders
    expect(latest.displayedEntries.map((entry) => entry.key)).toEqual([
      lNew.key,
      gh9.key,
      gh8.key,
      lOld.key,
      lExtra.key,
      jOld.key,
      glOld.key
    ])

    // Switching to a new query clears kept rows; a subsequent Linear batch while loading renders once.
    act(() => {
      tree!.update(
        createElement(Screen, {
          overrides: {
            appliedQuery: 'is:issue is:open auth',
            githubPages: [[gh9, gh8]],
            streamRows: [],
            loading: true,
            taskListSettled: false,
            githubHasMorePages: true
          }
        })
      )
    })
    renders = 0
    act(() => {
      tree!.update(
        createElement(Screen, {
          overrides: {
            appliedQuery: 'is:issue is:open auth',
            githubPages: [[gh9, gh8]],
            streamRows: [{ provider: 'linear', query: 'auth', params: {}, items: [lNew] }],
            loading: true,
            taskListSettled: false,
            githubHasMorePages: true
          }
        })
      )
    })
    const newQueryBatchRenders = renders

    // When GitHub settles for the new query, older rows from the previous query are not kept.
    const ghSearch = githubIssue(10)
    act(() => {
      tree!.update(
        createElement(Screen, {
          overrides: {
            appliedQuery: 'is:issue is:open auth',
            githubPages: [[ghSearch]],
            streamRows: [{ provider: 'linear', query: 'auth', params: {}, items: [lNew, lOld] }],
            loading: false,
            taskListSettled: true,
            githubHasMorePages: true
          }
        })
      )
    })
    expect(latest.displayedEntries.map((entry) => entry.key)).toEqual([lNew.key, ghSearch.key])

    expect({
      pendingBatchRenders,
      githubSettleRenders,
      newQueryBatchRenders
    }).toEqual({
      pendingBatchRenders: 4,
      githubSettleRenders: 1,
      newQueryBatchRenders: 1
    })
  })
})
