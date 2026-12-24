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
import { taskProject } from '../repositories/mobile-tasks-repository-presentation'
import { orderGitHubTasksByRepo } from '../task-list/github-task-order'
import {
  forYouSections,
  itemEntries,
  mergeWithGitHub,
  newestFirst,
  otherSourceItems,
  projectEntries,
  sectionEntries
} from '../task-list/task-entries'
import {
  mobileTasksListShowsError,
  renderMobileTasksListState
} from '../task-list/mobile-tasks-list-state'
import { steadyEntries } from '../task-list/use-steady-entries'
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

const githubIssue = (
  number: number,
  state: 'open' | 'closed' = 'open',
  type: 'issue' | 'pr' = 'issue',
  createdAt = `2026-12-${String(10 + number).padStart(2, '0')}T00:00:00Z`
): Extract<TaskItem, { provider: 'github' }> =>
  createGitHubTask(REPO, {
    id: `gh-${type}-${state}-${number}`,
    type,
    number,
    title: `GitHub ${type} ${state} #${number}`,
    state,
    url: `https://github.com/acme/orca/issues/${number}`,
    labels: [],
    createdAt,
    updatedAt: createdAt,
    author: 'alice'
  })

const linearIssue = (
  id: string,
  stateType: 'unstarted' | 'completed' = 'unstarted',
  createdAt = '2026-12-15T00:00:00Z',
  team = { id: 'team-1', name: 'Stably', key: 'STA' }
): TaskItem =>
  createLinearTask({
    id,
    identifier: `STA-${id}`,
    title: `Linear ${stateType} ${id}`,
    url: `https://linear.app/stably/issue/STA-${id}`,
    state: { name: stateType === 'completed' ? 'Done' : 'Todo', type: stateType, color: '#fff' },
    team,
    labels: [],
    priority: 1,
    createdAt,
    updatedAt: createdAt
  })

const jiraIssue = (
  key: string,
  categoryKey: 'new' | 'done' = 'new',
  createdAt = '2026-12-16T00:00:00Z',
  project = { id: 'proj-1', key: 'ACME', name: 'Acme' },
  siteId = 'site-1'
): TaskItem =>
  createJiraTask({
    id: key,
    key,
    title: `Jira ${key}`,
    url: `https://acme.atlassian.net/browse/${key}`,
    siteId,
    siteName: 'Acme',
    project,
    issueType: { id: 'type-1', name: 'Task' },
    status: {
      id: categoryKey === 'done' ? 'status-done' : 'status-todo',
      name: categoryKey === 'done' ? 'Done' : 'To Do',
      categoryKey,
      categoryName: categoryKey === 'done' ? 'Done' : 'To Do'
    },
    labels: [],
    createdAt,
    updatedAt: createdAt
  })

const gitlabMr = (number: number): TaskItem =>
  createGitLabTask(REPO, {
    id: `mr-${number}`,
    type: 'mr',
    number,
    title: `GitLab MR !${number}`,
    state: 'opened',
    url: `https://gitlab.com/acme/orca/-/merge_requests/${number}`,
    labels: [],
    createdAt: '2026-12-17T00:00:00Z',
    updatedAt: '2026-12-17T00:00:00Z',
    author: 'bob'
  })

const SOURCE_ERROR: TaskWorkspacesModel['githubSourceErrors'][number] = {
  repoId: REPO.id,
  repoPath: REPO.path,
  source: { owner: 'acme', repo: 'orca' },
  message: 'Rate limited'
}

const SOURCE_FALLBACK: TaskWorkspacesModel['githubSourceFallbacks'][number] = {
  repoId: REPO.id,
  repoPath: REPO.path,
  repoLabel: 'orca'
}

type HarnessOverrides = Partial<{
  hostId: string
  connState: 'connected' | 'disconnected'
  tasksView: 'for-you' | 'issues' | 'prs' | 'board'
  taskState: 'open' | 'merged' | 'closed'
  taskSort: 'updated' | 'repository'
  provider: 'github' | 'linear'
  githubKind: 'issues' | 'prs'
  githubMode: 'items' | 'project'
  listsGitHub: boolean
  query: string
  appliedQuery: string
  selectedRepoIds: Set<string>
  items: TaskItem[]
  githubPages: Extract<TaskItem, { provider: 'github' }>[][]
  streamRows: TaskStreamRows[]
  displayedEntries: TaskListEntry[]
  loading: boolean
  revalidating: boolean
  taskListSettled: boolean
  streamsSettled: boolean
  streamsReading: boolean
  tasksSupported: boolean
  tasksUnsupported: boolean
  taskStateHydrated: boolean
  error: string
  streamNotice: string
  githubCanShowPagination: boolean
  githubCanRetryPage: boolean
  githubHasMorePages: boolean
  githubSourceErrors: TaskWorkspacesModel['githubSourceErrors']
  githubSourceFallbacks: TaskWorkspacesModel['githubSourceFallbacks']
  linearIssuesForView: unknown[]
}>

function buildModel(overrides: HarnessOverrides = {}): TaskWorkspacesModel {
  const tasksView = overrides.tasksView ?? 'issues'
  const taskState = overrides.taskState ?? 'open'
  const taskSort = overrides.taskSort ?? 'updated'
  const githubKind = overrides.githubKind ?? (tasksView === 'prs' ? 'prs' : 'issues')
  const items = overrides.items ?? []
  const githubItems = items.filter(
    (item): item is Extract<TaskItem, { provider: 'github' }> => item.provider === 'github'
  )
  const githubPages = overrides.githubPages ?? (githubItems.length > 0 ? [githubItems] : [])
  const streamRows = overrides.streamRows ?? []
  const baseQuery = githubKind === 'prs' ? `is:pr is:${taskState}` : `is:issue is:${taskState}`
  const githubHasMorePages = overrides.githubHasMorePages ?? false
  const displayedEntries =
    overrides.displayedEntries ??
    (tasksView === 'board'
      ? []
      : tasksView === 'for-you'
        ? (() => {
            const rows = forYouSections(streamRows, '')
            return [
              ...sectionEntries('review', 'Needs your review', rows.review),
              ...sectionEntries('mine', 'Your pull requests', rows.mine),
              ...sectionEntries('assigned', 'Assigned to you', rows.assigned)
            ]
          })()
        : (() => {
            const others = otherSourceItems(streamRows, tasksView, taskState)
            if (taskSort === 'repository') {
              return projectEntries(
                [...orderGitHubTasksByRepo(githubItems).flat(), ...newestFirst(others)],
                (item) => taskProject(item, REPOS_BY_ID)
              )
            }
            return itemEntries(mergeWithGitHub(githubItems, others, githubHasMorePages))
          })())
  const raw = {
    hostId: overrides.hostId ?? 'host-1',
    client: {},
    appliedGithubProjectSearch: undefined,
    connState: overrides.connState ?? 'connected',
    githubKind,
    githubMode: overrides.githubMode ?? 'items',
    githubProjectSearch: '',
    lastConnectedAt: 1,
    provider: overrides.provider ?? 'github',
    query: overrides.query ?? baseQuery,
    appliedQuery: overrides.appliedQuery ?? baseQuery,
    reconnectAttempts: 0,
    relayRecovery: { kind: 'idle' as const },
    taskState,
    taskSort,
    tasksView,
    listsGitHub: overrides.listsGitHub ?? tasksView !== 'for-you',
    selectedRepoIds: overrides.selectedRepoIds ?? new Set<string>(),
    reposById: REPOS_BY_ID,
    items,
    githubPages,
    streamRows,
    displayedEntries,
    loading: overrides.loading ?? false,
    revalidating: overrides.revalidating ?? false,
    taskListSettled: overrides.taskListSettled ?? true,
    streamsSettled: overrides.streamsSettled ?? true,
    streamsReading: overrides.streamsReading ?? false,
    tasksSupported: overrides.tasksSupported ?? true,
    tasksUnsupported: overrides.tasksUnsupported ?? false,
    taskStateHydrated: overrides.taskStateHydrated ?? true,
    error: overrides.error ?? '',
    streamNotice: overrides.streamNotice ?? '',
    githubCanShowPagination: overrides.githubCanShowPagination ?? false,
    githubCanRetryPage: overrides.githubCanRetryPage ?? false,
    githubHasMorePages,
    githubSourceErrors: overrides.githubSourceErrors ?? [],
    githubSourceFallbacks: overrides.githubSourceFallbacks ?? [],
    linearIssuesForView: overrides.linearIssuesForView ?? [],
    refreshTasks: vi.fn()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness supplies the TaskWorkspacesModel slice consumed by useMobileTasksConnectionPresentation and mobile-tasks-list-state.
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

function mountPresentation(initial: HarnessOverrides) {
  let latest!: ConnectionPresentationModel
  function Harness({ overrides }: { overrides: HarnessOverrides }) {
    latest = useMobileTasksConnectionPresentation(buildModel(overrides))
    return null
  }
  act(() => {
    tree = create(createElement(Harness, { overrides: initial }))
  })
  return {
    current: () => latest,
    update: (next: HarnessOverrides) => {
      act(() => {
        tree!.update(createElement(Harness, { overrides: next }))
      })
    }
  }
}

function listStateKind(
  model: ConnectionPresentationModel,
  itemCount = model.displayedEntries.length
) {
  const node = renderMobileTasksListState(model, itemCount, 0)
  if (!node) {
    return null
  }
  if (node.props.loading === true) {
    return 'loading'
  }
  return typeof node.type === 'function' ? node.type.name : String(node.type)
}

describe('useMobileTasksConnectionPresentation ready-source rendering', () => {
  it('shows ready Linear/Jira issues while GitHub is still loading, and keeps spinner when all ready sources are empty', () => {
    const linear = linearIssue('101')
    const jira = jiraIssue('ACME-7')
    const harness = mountPresentation({
      tasksView: 'issues',
      loading: true,
      taskListSettled: false,
      streamsSettled: true,
      streamsReading: false,
      streamRows: [{ provider: 'linear', query: '', params: {}, items: [linear] }]
    })

    // Linear arrived while GitHub is still loading: rows show immediately with revalidating indicator.
    expect(harness.current().loading).toBe(false)
    expect(harness.current().revalidating).toBe(true)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([linear.key])
    expect(listStateKind(harness.current())).toBeNull()

    // Jira arrived while Linear is still reading and GitHub is still loading: ready rows still show.
    harness.update({
      tasksView: 'issues',
      loading: true,
      taskListSettled: false,
      streamsSettled: false,
      streamsReading: true,
      streamRows: [
        { provider: 'linear', query: '', params: {}, items: [] },
        { provider: 'jira', query: '', params: {}, items: [jira] }
      ]
    })
    expect(harness.current().loading).toBe(false)
    expect(harness.current().revalidating).toBe(true)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([jira.key])
    expect(listStateKind(harness.current())).toBeNull()

    // Linear and Jira both settled empty while GitHub is still loading: spinner stays up (no empty flash).
    harness.update({
      tasksView: 'issues',
      loading: true,
      taskListSettled: false,
      streamsSettled: true,
      streamsReading: false,
      streamRows: [
        { provider: 'linear', query: '', params: {}, items: [] },
        { provider: 'jira', query: '', params: {}, items: [] }
      ]
    })
    expect(harness.current().loading).toBe(true)
    expect(harness.current().revalidating).toBe(false)
    expect(listStateKind(harness.current())).toBe('loading')

    // Once GitHub also settles empty, empty state replaces the spinner.
    harness.update({
      tasksView: 'issues',
      loading: false,
      taskListSettled: true,
      streamsSettled: true,
      streamsReading: false,
      streamRows: [
        { provider: 'linear', query: '', params: {}, items: [] },
        { provider: 'jira', query: '', params: {}, items: [] }
      ]
    })
    expect(harness.current().loading).toBe(false)
    expect(listStateKind(harness.current())).not.toBe('loading')
    expect(listStateKind(harness.current())).not.toBeNull()
  })

  it('shows ready rows on Pull requests and For you while GitHub is slow, without flashing empty state when empty', () => {
    const mr = gitlabMr(42)
    const harness = mountPresentation({
      tasksView: 'prs',
      loading: true,
      taskListSettled: false,
      streamsSettled: true,
      streamRows: [{ provider: 'gitlab', query: '', params: {}, items: [mr] }]
    })
    expect(harness.current().loading).toBe(false)
    expect(harness.current().revalidating).toBe(true)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([mr.key])
    expect(listStateKind(harness.current())).toBeNull()

    // Pull requests with empty GitLab while GitHub is still loading keeps spinner.
    harness.update({
      tasksView: 'prs',
      loading: true,
      taskListSettled: false,
      streamsSettled: true,
      streamRows: [{ provider: 'gitlab', query: '', params: {}, items: [] }]
    })
    expect(harness.current().loading).toBe(true)
    expect(listStateKind(harness.current())).toBe('loading')

    // For you: Linear assigned item ready while GitHub streams are still reading shows immediately.
    const assigned = linearIssue('202')
    harness.update({
      tasksView: 'for-you',
      listsGitHub: false,
      loading: false,
      taskListSettled: true,
      streamsSettled: false,
      streamsReading: true,
      streamRows: [
        { provider: 'github', section: 'review', query: '', params: {}, items: [] },
        { provider: 'linear', section: 'assigned', query: '', params: {}, items: [assigned] }
      ]
    })
    expect(harness.current().loading).toBe(false)
    expect(harness.current().revalidating).toBe(true)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toContain(assigned.key)
    expect(listStateKind(harness.current())).toBeNull()

    // For you: all arrived streams empty while GitHub streams still reading keeps spinner.
    harness.update({
      tasksView: 'for-you',
      listsGitHub: false,
      loading: false,
      taskListSettled: true,
      streamsSettled: false,
      streamsReading: true,
      streamRows: [
        { provider: 'github', section: 'review', query: '', params: {}, items: [] },
        { provider: 'linear', section: 'assigned', query: '', params: {}, items: [] }
      ]
    })
    expect(harness.current().loading).toBe(true)
    expect(listStateKind(harness.current())).toBe('loading')
  })

  it('hides stale GitHub rows, banners, and pagination on filter change while rendering fresh Linear rows immediately', () => {
    const ghOpen = githubIssue(1, 'open')
    const openItems = [ghOpen]
    const openPages = [[ghOpen]]
    const ghClosed = githubIssue(2, 'closed')
    const closedPages = [[ghClosed]]
    const linearClosed = linearIssue('303', 'completed')

    // Start settled on Open issues with a GitHub issue, banners, and pagination controls.
    const harness = mountPresentation({
      tasksView: 'issues',
      taskState: 'open',
      items: openItems,
      githubPages: openPages,
      loading: false,
      taskListSettled: true,
      streamsSettled: true,
      githubCanShowPagination: true,
      githubCanRetryPage: true,
      githubSourceErrors: [SOURCE_ERROR],
      githubSourceFallbacks: [SOURCE_FALLBACK]
    })
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([ghOpen.key])
    expect(harness.current().githubSourceErrors).toEqual([SOURCE_ERROR])
    expect(harness.current().githubSourceFallbacks).toEqual([SOURCE_FALLBACK])

    // Frame 1 of switching Open -> Closed (before loadTasks sets loading=true): stale Open GitHub state must not leak,
    // even if a non-load item mutation (like PR check refresh) replaced the items array reference.
    harness.update({
      tasksView: 'issues',
      taskState: 'closed',
      items: [{ ...ghOpen }],
      githubPages: openPages,
      loading: false,
      taskListSettled: true,
      streamsSettled: false,
      streamsReading: true,
      streamRows: [{ provider: 'linear', query: '', params: {}, items: [] }],
      githubCanShowPagination: true,
      githubCanRetryPage: true,
      githubSourceErrors: [SOURCE_ERROR],
      githubSourceFallbacks: [SOURCE_FALLBACK]
    })
    expect(harness.current().displayedEntries).toEqual([])
    expect(harness.current().loading).toBe(true)
    expect(harness.current().githubCanShowPagination).toBe(false)
    expect(harness.current().githubCanRetryPage).toBe(false)
    expect(harness.current().githubSourceErrors).toEqual([])
    expect(harness.current().githubSourceFallbacks).toEqual([])

    // Switching straight back to Open before Closed settles restores Open without spinning.
    harness.update({
      tasksView: 'issues',
      taskState: 'open',
      items: openItems,
      githubPages: openPages,
      loading: false,
      taskListSettled: true,
      streamsSettled: true,
      githubSourceErrors: [SOURCE_ERROR],
      githubSourceFallbacks: [SOURCE_FALLBACK]
    })
    expect(harness.current().loading).toBe(false)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([ghOpen.key])

    // Switch back to Closed: loadTasks sets loading=true, Linear Closed arrives (even under repository sort & stale githubHasMorePages).
    harness.update({
      tasksView: 'issues',
      taskState: 'closed',
      taskSort: 'repository',
      items: openItems,
      githubPages: openPages,
      githubHasMorePages: true,
      loading: true,
      taskListSettled: true,
      streamsSettled: true,
      streamsReading: false,
      streamRows: [{ provider: 'linear', query: '', params: {}, items: [linearClosed] }]
    })
    expect(harness.current().loading).toBe(false)
    expect(harness.current().revalidating).toBe(true)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([
      'section:team-1',
      linearClosed.key
    ])
    expect(listStateKind(harness.current())).toBeNull()

    // GitHub Closed finishes: both GitHub Closed and Linear Closed show, revalidating clears.
    harness.update({
      tasksView: 'issues',
      taskState: 'closed',
      items: [ghClosed],
      githubPages: closedPages,
      loading: false,
      taskListSettled: true,
      streamsSettled: true,
      streamsReading: false,
      streamRows: [{ provider: 'linear', query: '', params: {}, items: [linearClosed] }]
    })
    expect(harness.current().loading).toBe(false)
    expect(harness.current().revalidating).toBe(false)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([
      linearClosed.key,
      ghClosed.key
    ])
  })

  it('does not get stuck stale when stored rows paint before hydration or structural sharing reuses items', () => {
    const ghIssue = githubIssue(7, 'open')
    const sharedItems = [ghIssue]
    const storedPages = [[ghIssue]]

    // Stored lastList paints repo-1 rows before hydration finishes (selectedRepoIds still empty).
    const harness = mountPresentation({
      tasksView: 'issues',
      tasksSupported: false,
      taskStateHydrated: false,
      selectedRepoIds: new Set<string>(),
      items: sharedItems,
      githubPages: storedPages,
      loading: false,
      taskListSettled: true,
      streamsSettled: false
    })
    expect(harness.current().showsKeptRows).toBe(true)
    expect(harness.current().loading).toBe(false)
    expect(harness.current().revalidating).toBe(false)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([ghIssue.key])

    // Hydration applies defaultRepoSelection=['repo-1'] and enables live loads.
    harness.update({
      selectedRepoIds: new Set([REPO.id]),
      items: sharedItems,
      githubPages: storedPages
    })
    expect(harness.current().loading).toBe(false)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([ghIssue.key])

    // Now switch to another repo filter, then settle with structural-sharing reusing `sharedItems`
    // while `setGithubPages` allocates a fresh outer array.
    harness.update({
      selectedRepoIds: new Set(['repo-2']),
      items: sharedItems,
      githubPages: storedPages
    })
    expect(harness.current().loading).toBe(true)
    expect(harness.current().displayedEntries).toEqual([])

    const refreshedPages = [sharedItems]
    harness.update({
      selectedRepoIds: new Set(['repo-2']),
      items: sharedItems,
      githubPages: refreshedPages
    })
    expect(harness.current().loading).toBe(false)
    expect(harness.current().revalidating).toBe(false)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([ghIssue.key])
  })

  it('keeps board loading state and handles stream failures without hiding ready rows or stopping GitHub wait', () => {
    const linear = linearIssue('404')
    const harness = mountPresentation({
      tasksView: 'board',
      provider: 'linear',
      items: [linear],
      linearIssuesForView: [linear.source],
      loading: true,
      taskListSettled: true,
      streamsSettled: true
    })
    expect(harness.current().loading).toBe(true)
    expect(listStateKind(harness.current(), 1)).toBe('loading')

    // Stream notice alone while GitHub has not settled and no rows arrived keeps spinner up.
    harness.update({
      tasksView: 'issues',
      provider: 'github',
      items: [],
      loading: false,
      taskListSettled: false,
      streamsSettled: true,
      streamNotice: 'Linear failed',
      error: ''
    })
    expect(harness.current().loading).toBe(true)
    expect(mobileTasksListShowsError(harness.current())).toBe(false)

    // Ready Jira row alongside a Linear stream error while GitHub is loading shows rows + banner.
    const jira = jiraIssue('ACME-9')
    harness.update({
      tasksView: 'issues',
      provider: 'github',
      items: [],
      loading: true,
      taskListSettled: false,
      streamsSettled: true,
      streamNotice: 'Linear failed',
      error: '',
      streamRows: [{ provider: 'jira', query: '', params: {}, items: [jira] }]
    })
    expect(harness.current().loading).toBe(false)
    expect(harness.current().revalidating).toBe(true)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([jira.key])
    expect(listStateKind(harness.current())).toBeNull()
    expect(mobileTasksListShowsError(harness.current())).toBe(false)
  })

  it('hides stale pages after pagination on filter switch and settles cleanly after an empty loading switch', () => {
    const ghClosed1 = githubIssue(11, 'closed')
    const ghClosed2 = githubIssue(12, 'closed')
    const ghOpen = githubIssue(13, 'open')
    const page1 = [[ghClosed1]]
    const twoPages = [[ghClosed1], [ghClosed2]]
    const openPages = [[ghOpen]]

    // Start empty and loading on Open, switch to Closed before anything lands, then settle Closed.
    const harness = mountPresentation({ loading: true, taskListSettled: false })
    harness.update({ taskState: 'closed', loading: true, taskListSettled: false })
    harness.update({ taskState: 'closed', items: [ghClosed1], githubPages: page1 })
    expect(harness.current().loading).toBe(false)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([ghClosed1.key])

    // Load page 2 on Closed, then switch to Open: page 2's rows must not leak on Frame 1.
    const closedTwoPages = {
      taskState: 'closed' as const,
      items: [ghClosed1, ghClosed2],
      githubPages: twoPages,
      githubCanShowPagination: true
    }
    harness.update(closedTwoPages)
    harness.update({ ...closedTwoPages, taskState: 'open' })
    expect(harness.current().displayedEntries).toEqual([])
    expect(harness.current().loading).toBe(true)
    expect(harness.current().githubCanShowPagination).toBe(false)

    // Switching straight back to Closed before Open settles restores both pages immediately.
    harness.update(closedTwoPages)
    expect(harness.current().loading).toBe(false)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([
      ghClosed1.key,
      ghClosed2.key
    ])

    // Switching to Open again and settling replaces stale pages cleanly.
    harness.update({ taskState: 'open', items: [ghClosed1, ghClosed2], githubPages: twoPages })
    expect(harness.current().loading).toBe(true)
    expect(harness.current().displayedEntries).toEqual([])

    harness.update({ taskState: 'open', items: [ghOpen], githubPages: openPages })
    expect(harness.current().loading).toBe(false)
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([ghOpen.key])
  })

  it('keeps older Linear and Jira rows already shown while GitHub loads under Newest sort without lifting the watermark for unshown rows', () => {
    const lNew = linearIssue('501', 'unstarted', '2026-12-20T00:00:00Z')
    const lOld = linearIssue('502', 'unstarted', '2026-01-05T00:00:00Z')
    const jOld = jiraIssue('ACME-50', 'new', '2026-01-02T00:00:00Z')
    const jMid = jiraIssue('ACME-52', 'new', '2026-07-01T00:00:00Z')
    const jLate = jiraIssue('ACME-51', 'new', '2026-01-01T00:00:00Z')
    const gh9 = githubIssue(9, 'open')
    const gh8 = githubIssue(8, 'open')
    const gh7 = githubIssue(7, 'open', 'issue', '2026-06-01T00:00:00Z')
    const openRows = (jiraItems: TaskItem[]): TaskStreamRows[] => [
      { provider: 'linear', query: '', params: {}, items: [lNew, lOld] },
      { provider: 'jira', query: '', params: {}, items: jiraItems }
    ]
    const keys = () => harness.current().displayedEntries.map((entry) => entry.key)
    const scrolledKeys = (prev: TaskListEntry[]) =>
      [
        ...steadyEntries(prev, harness.current().steadyBaseEntries),
        ...harness.current().keptOtherEntries
      ].map((entry) => entry.key)

    const harness = mountPresentation({
      loading: true,
      taskListSettled: false,
      streamRows: openRows([jOld])
    })
    expect(keys()).toEqual([lNew.key, lOld.key, jOld.key])
    const pendingBase = harness.current().steadyBaseEntries

    const settledOpen = {
      items: [gh9, gh8],
      githubPages: [[gh9, gh8]],
      githubHasMorePages: true,
      streamRows: openRows([jOld])
    }
    const page1Keys = [lNew.key, gh9.key, gh8.key, lOld.key, jOld.key]
    harness.update(settledOpen)
    expect(keys()).toEqual(page1Keys)
    expect(scrolledKeys(pendingBase)).toEqual(page1Keys)

    // A late older Jira row arriving after GitHub settled was never shown before, so it waits.
    harness.update({ ...settledOpen, streamRows: openRows([jOld, jLate]) })
    expect(keys()).toEqual(page1Keys)

    // Page 2 adds GitHub rows and releases a newly eligible row above the kept tail, even while scrolled.
    const page1Base = harness.current().steadyBaseEntries
    const withPage2 = {
      ...settledOpen,
      items: [gh9, gh8, gh7],
      githubPages: [[gh9, gh8], [gh7]],
      streamRows: openRows([jOld, jMid, jLate])
    }
    const page2Keys = [lNew.key, gh9.key, gh8.key, jMid.key, gh7.key, lOld.key, jOld.key]
    harness.update(withPage2)
    expect(keys()).toEqual(page2Keys)
    expect(scrolledKeys(page1Base)).toEqual(page2Keys)

    // Round-tripping through Repository sort preserves kept rows when returning to Newest.
    harness.update({ ...withPage2, taskSort: 'repository' })
    harness.update({ ...withPage2, taskSort: 'updated' })
    expect(keys()).toEqual(page2Keys)

    harness.update({ ...withPage2, githubHasMorePages: false })
    expect(keys()).toEqual([...page2Keys, jLate.key])

    // Changing search query resets kept rows: the same lOld row waits if GitHub settles first.
    const ghSearch = githubIssue(10, 'open')
    harness.update({
      ...withPage2,
      appliedQuery: 'is:issue is:open auth',
      loading: true,
      taskListSettled: false,
      streamsSettled: false,
      streamRows: [{ provider: 'linear', query: 'auth', params: {}, items: [] }]
    })
    harness.update({
      appliedQuery: 'is:issue is:open auth',
      items: [ghSearch],
      githubPages: [[ghSearch]],
      githubHasMorePages: true,
      streamRows: [{ provider: 'linear', query: 'auth', params: {}, items: [lOld] }]
    })
    expect(keys()).toEqual([ghSearch.key])
  })

  it('keeps same-named Linear and Jira groups contiguous with site-qualified keys while GitHub loads under Repository sort', () => {
    const platformTeam = { id: 'team-platform', name: 'Platform', key: 'PLAT' }
    const platformProj = { id: '10000', key: 'PLAT', name: 'Platform' }
    const coreProj = { id: '10000', key: 'CORE', name: 'Core' }
    const lNew = linearIssue('plat-1', 'unstarted', '2026-12-20T00:00:00Z', platformTeam)
    const lOld = linearIssue('plat-2', 'unstarted', '2026-12-10T00:00:00Z', platformTeam)
    const jNew = jiraIssue('PLAT-10', 'new', '2026-12-15T00:00:00Z', platformProj, 'site-a')
    const jOld = jiraIssue('PLAT-11', 'new', '2026-12-05T00:00:00Z', platformProj, 'site-a')
    const jCore = jiraIssue('CORE-1', 'new', '2026-12-12T00:00:00Z', coreProj, 'site-b')
    const streamRows: TaskStreamRows[] = [
      { provider: 'linear', query: '', params: {}, items: [lNew, lOld] },
      { provider: 'jira', query: '', params: {}, items: [jNew, jOld, jCore] }
    ]
    const harness = mountPresentation({
      taskSort: 'repository',
      loading: true,
      taskListSettled: false,
      streamRows
    })

    const entries = harness.current().displayedEntries
    const sectionKeys = entries
      .filter((entry) => entry.type === 'section')
      .map((entry) => entry.key)
    expect(new Set(sectionKeys).size).toBe(sectionKeys.length)
    expect(entries.map((entry) => entry.key)).toEqual([
      'section:site-b:10000',
      jCore.key,
      'section:site-a:10000',
      jNew.key,
      jOld.key,
      'section:team-platform',
      lNew.key,
      lOld.key
    ])

    // Once GitHub settles, non-GitHub section keys and group order match the settled list.
    const ghOrca = githubIssue(1, 'open')
    harness.update({ taskSort: 'repository', items: [ghOrca], githubPages: [[ghOrca]], streamRows })
    expect(harness.current().displayedEntries.map((entry) => entry.key)).toEqual([
      'section:site-b:10000',
      jCore.key,
      'section:repo-1',
      ghOrca.key,
      'section:site-a:10000',
      jNew.key,
      jOld.key,
      'section:team-platform',
      lNew.key,
      lOld.key
    ])
  })
})
