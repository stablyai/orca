// Perf contract for STA-32826 (regression from #77901): loading additional GitHub pages,
// refreshing, or painting saved results on the same filter must not trigger an extra screen
// render per githubPages update in useMobileTasksConnectionPresentation.
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaskItem, TaskListEntry } from '../mobile-tasks-project-workspace-types'
import type { TaskWorkspacesModel } from '../task-workspaces/use-task-workspaces'
import { createGitHubTask } from '../item-detail/mobile-tasks-item-mapping'
import { itemEntries } from '../task-list/task-entries'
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

type ModelOverrides = {
  githubPages: Extract<TaskItem, { provider: 'github' }>[][]
  loading?: boolean
  taskListSettled?: boolean
}

function buildModel(overrides: ModelOverrides): TaskWorkspacesModel {
  const items = overrides.githubPages.flat()
  const displayedEntries: TaskListEntry[] = itemEntries(items)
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
    query: 'is:issue is:open',
    appliedQuery: 'is:issue is:open',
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
    streamRows: [],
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
    githubHasMorePages: true,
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
})
