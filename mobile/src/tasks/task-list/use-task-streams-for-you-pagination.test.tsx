import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, useRef, useState, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import { translate } from '../../i18n/mobile-i18n'
import type * as HostQueryPersistence from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { TaskItem, TaskListEntry } from '../mobile-tasks-project-workspace-types'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { TaskListSnapshot } from '../screen-state/task-queries'
import { taskStreamKey, taskStreamStorage } from '../screen-state/task-query-storage'
import { MobileTasksList } from './MobileTasksList'
import { renderMobileTasksListState } from './mobile-tasks-list-state'
import { forYouSections, sectionEntries } from './task-entries'
import { taskStreams } from './task-streams'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useTaskStreams, type TaskStreamsModel } from './use-task-streams'

const mockEl = vi.hoisted(
  () => (name: string) => (props: Record<string, unknown>) => createElement(name, props)
)
vi.mock('react-native', () => ({
  ActivityIndicator: mockEl('ActivityIndicator'),
  FlatList: ({
    ListHeaderComponent,
    ListFooterComponent,
    ...props
  }: {
    ListHeaderComponent?: ReactNode
    ListFooterComponent?: ReactNode
    [key: string]: unknown
  }) => createElement('FlatList', props, ListHeaderComponent, ListFooterComponent),
  Pressable: mockEl('Pressable'),
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  Text: mockEl('Text'),
  View: mockEl('View'),
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'Animated.View' },
  Easing: { bezier: () => () => 0 }
}))
vi.mock('../../components/feedback/MobileStateView', () => ({
  MobileStateButton: mockEl('MobileStateButton'),
  MobileStateView: mockEl('MobileStateView'),
  MobileLoadErrorState: mockEl('MobileLoadErrorState'),
  MobileNoMatchState: mockEl('MobileNoMatchState'),
  MobileOfflineState: mockEl('MobileOfflineState')
}))
vi.mock('../../components/host-connection/HostOfflineBanner', () => ({
  HostOfflineBanner: mockEl('HostOfflineBanner'),
  useHostOfflineBanner: () => null
}))
vi.mock('../../host-update-notice/HostUpdateNotice', () => ({
  HostUpdateNotice: mockEl('HostUpdateNotice')
}))
vi.mock('../../transport/connection/host-client-hooks', () => ({ useForceReconnect: () => null }))
vi.mock('../../host-descriptors/use-host-display', () => ({
  useHostDisplay: () => ({ title: 'Host' })
}))
vi.mock('../../host-catalog/use-host-profile', () => ({ useHostProfile: () => null }))
vi.mock('../../platform/external-links/external-link', () => ({ openExternalLink: vi.fn() }))
vi.mock('./TaskListRow', () => ({ TaskListRow: mockEl('TaskListRow') }))
vi.mock('lucide-react-native', () => ({ Inbox: mockEl('Inbox') }))
vi.mock('../../query/host-query-persistence', async (importOriginal) => {
  const original = await importOriginal<typeof HostQueryPersistence>()
  return {
    ...original,
    restoreStoredHostQueries: async () => {}
  }
})

type RecordedCall = {
  method: string
  params: Record<string, unknown> | undefined
}

type RawGitHubItem = {
  id: string
  type: 'pr' | 'issue'
  number: number
  title: string
  state: 'open'
  url: string
  labels: string[]
  createdAt: string
  updatedAt: string
  author: string
}

const NOOP = () => {}
const DISCONNECTED_JIRA = { connected: false, sites: [], selection: null, credentialError: null }

function makeRepos(count: number): RepoSummary[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `repo-${index + 1}`,
    displayName: `project-${index + 1}`,
    path: `/work/project-${index + 1}`,
    kind: 'git' as const
  }))
}

function makeRawItem(
  repoId: string,
  kind: 'pr' | 'issue',
  number: number,
  title: string,
  dayOffset = 0
): RawGitHubItem {
  const ts = new Date(Date.UTC(2026, 11, 20) - dayOffset * 3_600_000).toISOString()
  return {
    id: `${repoId}:${kind}:${number}`,
    type: kind,
    number,
    title,
    state: 'open',
    url: `https://github.com/acme/${repoId}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`,
    labels: [],
    createdAt: ts,
    updatedAt: ts,
    author: 'alice'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

type PageHandler = (args: {
  repoId: string
  query: string
  page: number
  limit: number
  wakeWslDistro?: boolean
}) =>
  | { items: RawGitHubItem[]; error?: string; errors?: unknown }
  | Promise<{ items: RawGitHubItem[]; error?: string; errors?: unknown }>

function makeClient(options: {
  sent: RecordedCall[]
  onGitHubQuery: PageHandler
  linearItems?: unknown[]
}): RpcClient {
  const sendRequest: RpcClient['sendRequest'] = async (method, params): Promise<RpcResponse> => {
    const record = isRecord(params) ? params : undefined
    options.sent.push({ method, params: record })
    const repoParam = typeof record?.repo === 'string' ? record.repo : 'id:unknown'
    const repoId = repoParam.replace(/^id:/, '')
    const page = typeof record?.page === 'number' ? record.page : 1
    const limit = typeof record?.limit === 'number' ? record.limit : 36
    const wakeWslDistro = record?.wakeWslDistro === true
    if (method === 'github.listWorkItemsBatch') {
      const queries = Array.isArray(record?.queries)
        ? record.queries.filter((q): q is string => typeof q === 'string')
        : []
      const results = await Promise.all(
        queries.map((query) => options.onGitHubQuery({ repoId, query, page, limit, wakeWslDistro }))
      )
      return { id: String(options.sent.length), ok: true, result: { results } }
    }
    if (method === 'github.listWorkItems') {
      const query = typeof record?.query === 'string' ? record.query : ''
      const outcome = await options.onGitHubQuery({ repoId, query, page, limit, wakeWslDistro })
      return outcome.error
        ? {
            id: String(options.sent.length),
            ok: false,
            error: { code: 'internal_error', message: outcome.error }
          }
        : {
            id: String(options.sent.length),
            ok: true,
            result: { items: outcome.items, ...(outcome.errors ? { errors: outcome.errors } : {}) }
          }
    }
    return {
      id: String(options.sent.length),
      ok: true,
      result: method === 'linear.listIssues' ? { items: options.linearItems ?? [] } : null
    }
  }
  return {
    sendRequest,
    subscribe: () => NOOP,
    updateTerminalSubscriptionViewport: NOOP,
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 0,
    onStateChange: () => NOOP,
    notifyForeground: NOOP,
    close: NOOP
  }
}

function createForYouHarness(options: {
  repos: RepoSummary[]
  client: RpcClient
  visibleProviders?: readonly TaskProvider[]
  queryClient?: QueryClient
}) {
  const queryClient =
    options.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const visibleProviders = options.visibleProviders ?? (['github'] as const)
  const selectedLinearTeamIds = new Set<string>()
  const repoListEnsureLoaded = async () => options.repos
  let latest!: TaskStreamsModel
  let setConnStateState!: (next: 'connected' | 'disconnected') => void

  function Harness() {
    const [items, setItems] = useState<TaskItem[]>([])
    const [connState, setConnState] = useState<'connected' | 'disconnected'>('connected')
    const [selectedRepoIds] = useState<Set<string>>(() => new Set())
    const clientRef = useRef<RpcClient | null>(options.client)
    const defaultLinearTeamSelectionRef = useRef<string[] | null>(null)
    const jiraAccountBindingRef = useRef(null)
    const jiraStatusRequestIdRef = useRef(0)

    setConnStateState = setConnState

    const baseInput = {
      appliedQuery: '',
      client: options.client,
      clientRef,
      connState,
      defaultLinearTeamSelectionRef,
      githubKind: 'all' as const,
      hiddenSources: [] as const,
      hostCapabilities: null,
      hostId: 'host-1',
      items,
      jiraAccountBindingRef,
      jiraConnection: DISCONNECTED_JIRA,
      jiraStatusRequestIdRef,
      keepSettings: NOOP,
      linearConnected: visibleProviders.includes('linear'),
      repoListEnsureLoaded,
      repos: options.repos,
      selectedGitLabTodoRepoId: null,
      selectedLinearTeamIds,
      selectedLinearWorkspaceId: null,
      selectedRepoIds,
      setItems,
      ...Object.fromEntries(
        'setJiraConnection setLinearConnected setLinearTeams setLinearWorkspaces setSelectedLinearTeamIds setSelectedLinearWorkspaceId'
          .split(' ')
          .map((k) => [k, NOOP])
      ),
      taskState: 'open' as const,
      taskStateHydrated: true,
      taskUiReady: true,
      tasksSupported: true,
      tasksView: 'for-you' as const,
      visibleProviders
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of ProviderLoadActionsModel read by useMobileTasksProviderLoadActions and useTaskStreams.
    const providerActions = useMobileTasksProviderLoadActions(baseInput as never)
    latest = useTaskStreams(providerActions)
    return null
  }

  let root: ReactTestRenderer | null = null
  return {
    queryClient,
    model: () => latest,
    setConnState: (next: 'connected' | 'disconnected') => {
      act(() => setConnStateState(next))
    },
    mount: () => {
      act(() => {
        root = create(
          <QueryClientProvider client={queryClient}>
            <Harness />
          </QueryClientProvider>
        )
      })
    },
    unmount: () => {
      act(() => root?.unmount())
      root = null
    }
  }
}

const tick = async () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

async function flushStreams(model: () => TaskStreamsModel): Promise<void> {
  for (let step = 0; step < 80; step += 1) {
    await tick()
    if (model().streamsSettled && !model().streamsReading) {
      return
    }
  }
  throw new Error('Timed out waiting for task streams to settle')
}

function buildForYouEntries(model: TaskStreamsModel, searchText = ''): TaskListEntry[] {
  const rows = forYouSections(model.streamRows, searchText)
  return [
    ...sectionEntries('review', 'Needs your review', rows.review),
    ...sectionEntries('mine', 'Your pull requests', rows.mine),
    ...sectionEntries('assigned', 'Assigned to you', rows.assigned)
  ]
}

function buildPresentationStub(
  model: TaskStreamsModel,
  searchText = ''
): ConnectionPresentationModel {
  const entries = buildForYouEntries(model, searchText)
  const raw = {
    ...model,
    colorScheme: 'dark',
    colors: { textPrimary: '#fff', textMuted: '#888' },
    t: translate,
    displayedEntries: entries,
    steadyBaseEntries: entries,
    keptOtherEntries: [],
    effectiveRepoIds: new Set<string>(),
    githubCanLoadUncountedNextPage: false,
    githubCanRetryPage: false,
    githubCanShowPagination: false,
    githubPages: [],
    githubPaginationLoading: false,
    githubTotalPages: 0,
    insets: { top: 0, right: 0, bottom: 0, left: 0 },
    loading: false,
    refreshing: false,
    taskSort: 'updated',
    workspaceFor: () => null,
    hasSearch: searchText.trim().length > 0,
    emptyLabel: searchText.trim().length > 0 ? 'No matching tasks' : 'Nothing needs you',
    error: model.streamNotice,
    searchText,
    query: searchText,
    appliedQuery: searchText,
    githubMode: 'items',
    provider: 'github',
    ...Object.fromEntries(
      'handleGitHubPageChange retryGitHubPage refreshTasks setActionItem setQuery setAppliedQuery setGithubProjectSearch setAppliedGithubProjectSearch'
        .split(' ')
        .map((key) => [key, vi.fn()])
    )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests wire real useTaskStreams output into MobileTasksList and renderMobileTasksListState.
  return raw as unknown as ConnectionPresentationModel
}

describe('For you stream pagination (STA-32757)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('loads page 2+ only for full repos/streams at the page-1 per-repo limit, updates counts/search, and keeps initial open at 1 batch RPC per repo', async () => {
    // 50 repos -> perRepoLimit = floor(100 / 50) = 2 items per repo per page.
    const repos = makeRepos(50)
    const sent: RecordedCall[] = []
    const client = makeClient({
      sent,
      onGitHubQuery: ({ repoId, query, page, limit }) => {
        if (query.includes('review-requested:@me')) {
          if (repoId === 'repo-1') {
            if (page === 1) {
              return {
                items: [
                  makeRawItem(repoId, 'pr', 101, 'Review PR 101', 1),
                  makeRawItem(repoId, 'pr', 100, 'Review PR 100', 2)
                ]
              }
            }
            if (page === 2) {
              expect(limit).toBe(2)
              return {
                items: [
                  // Include a shifted duplicate from page 1 + a new item so dedup & full-page counting are both verified.
                  makeRawItem(repoId, 'pr', 100, 'Review PR 100 (stale)', 2),
                  makeRawItem(repoId, 'pr', 99, 'Review PR 99 auth fix', 3)
                ]
              }
            }
            if (page === 3) {
              expect(limit).toBe(2)
              return {
                items: [makeRawItem(repoId, 'pr', 98, 'Review PR 98', 4)]
              }
            }
          }
          if (repoId === 'repo-2' && page === 1) {
            return { items: [makeRawItem(repoId, 'pr', 201, 'Review PR 201', 1)] }
          }
          return { items: [] }
        }
        if (query.includes('author:@me')) {
          if (repoId === 'repo-1') {
            if (page === 1) {
              return {
                items: [
                  makeRawItem(repoId, 'pr', 11, 'My PR 11', 1),
                  makeRawItem(repoId, 'pr', 10, 'My PR 10', 2)
                ]
              }
            }
            if (page === 2) {
              expect(limit).toBe(2)
              return { items: [makeRawItem(repoId, 'pr', 9, 'My PR 9', 3)] }
            }
          }
          if (repoId === 'repo-2') {
            if (page === 1) {
              return {
                items: [
                  makeRawItem(repoId, 'pr', 21, 'My PR 21', 1),
                  makeRawItem(repoId, 'pr', 20, 'My PR 20', 2)
                ]
              }
            }
            if (page === 2) {
              expect(limit).toBe(2)
              return { items: [] }
            }
          }
          return { items: [] }
        }
        // Assigned issues: fewer than limit (2) everywhere -> exhausted on page 1.
        if (repoId === 'repo-1' && page === 1) {
          return { items: [makeRawItem(repoId, 'issue', 301, 'Assigned issue 301', 1)] }
        }
        return { items: [] }
      },
      linearItems: [
        {
          id: 'lin-1',
          identifier: 'STA-1',
          title: 'Linear assigned task',
          url: 'https://linear.app/stably/issue/STA-1',
          updatedAt: '2026-12-20T00:00:00Z',
          priority: 2,
          labels: [],
          state: { name: 'Todo', type: 'unstarted', color: '#fff' },
          team: { id: 'team-1', name: 'Stably', key: 'STA' }
        }
      ]
    })

    const harness = createForYouHarness({
      repos,
      client,
      visibleProviders: ['github', 'linear']
    })
    try {
      harness.mount()
      await flushStreams(harness.model)

      // Initial open: exact same 50 batch RPCs (1 per repo) + 1 Linear RPC. 0 extra RPCs!
      expect(sent.filter((c) => c.method === 'github.listWorkItemsBatch')).toHaveLength(50)
      expect(sent.filter((c) => c.method === 'github.listWorkItems')).toHaveLength(0)
      expect(sent.filter((c) => c.method === 'linear.listIssues')).toHaveLength(1)

      expect(harness.model().streamsHasMore).toBe(true)
      expect(forYouSections(harness.model().streamRows, '').review).toHaveLength(3)
      // Search for "auth" on page 1 matches nothing yet; renderMobileTasksListState offers Show more.
      const noMatchElement = renderMobileTasksListState(
        buildPresentationStub(harness.model(), 'auth'),
        0,
        0
      )
      expect(noMatchElement?.props.secondaryAction?.label).toBe('Show more')

      // Load page 2: ONLY repo-1 (review + mine batched into 1 RPC) and repo-2 (mine only, 1 RPC).
      // 0 RPCs for assigned, Linear, or repos 3..50!
      sent.length = 0
      await act(async () => {
        await harness.model().loadMoreTaskStreams()
      })

      expect(sent).toHaveLength(2)
      const batchCalls = sent.filter((c) => c.method === 'github.listWorkItemsBatch')
      const singleCalls = sent.filter((c) => c.method === 'github.listWorkItems')
      expect(batchCalls).toHaveLength(1)
      expect(batchCalls[0]?.params).toMatchObject({
        repo: 'id:repo-1',
        page: 2,
        limit: 2,
        queries: ['review-requested:@me is:pr is:open', 'author:@me is:pr is:open']
      })
      expect(batchCalls[0]?.params?.wakeWslDistro).toBeUndefined()
      expect(singleCalls).toHaveLength(1)
      expect(singleCalls[0]?.params).toMatchObject({
        repo: 'id:repo-2',
        page: 2,
        limit: 2,
        query: 'author:@me is:pr is:open'
      })
      expect(singleCalls[0]?.params?.wakeWslDistro).toBeUndefined()
      expect(sent.filter((c) => c.method === 'linear.listIssues')).toHaveLength(0)

      // Page 2 appended PR 99 and PR 9, kept original PR 100 title (existing wins over duplicate), and review still has page 3!
      const sectionsAfterPage2 = forYouSections(harness.model().streamRows, '')
      expect(sectionsAfterPage2.review.map((i) => i.title)).toEqual([
        'Review PR 201',
        'Review PR 101',
        'Review PR 100',
        'Review PR 99 auth fix'
      ])
      expect(sectionsAfterPage2.mine.map((i) => i.title)).toContain('My PR 9')
      expect(forYouSections(harness.model().streamRows, 'auth').review.map((i) => i.title)).toEqual(
        ['Review PR 99 auth fix']
      )
      expect(harness.model().streamsHasMore).toBe(true)

      // Load page 3: ONLY repo-1 review (1 single RPC), then streamsHasMore becomes false.
      sent.length = 0
      await act(async () => {
        await harness.model().loadMoreTaskStreams()
      })

      expect(sent).toHaveLength(1)
      expect(sent[0]?.method).toBe('github.listWorkItems')
      expect(sent[0]?.params).toMatchObject({
        repo: 'id:repo-1',
        page: 3,
        limit: 2,
        query: 'review-requested:@me is:pr is:open'
      })
      expect(forYouSections(harness.model().streamRows, '').review).toHaveLength(5)
      expect(harness.model().streamsHasMore).toBe(false)

      // Calling loadMoreTaskStreams once exhausted issues 0 RPCs.
      sent.length = 0
      await act(async () => {
        await harness.model().loadMoreTaskStreams()
      })
      expect(sent).toEqual([])
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('ignores concurrent duplicate loadMore calls and retries only failed repos with wakeWslDistro', async () => {
    const repos = makeRepos(50) // perRepoLimit = 2
    const sent: RecordedCall[] = []
    let releasePage2!: () => void
    const page2Gate = new Promise<void>((resolve) => {
      releasePage2 = resolve
    })
    let failRepo2Page2 = true

    const client = makeClient({
      sent,
      onGitHubQuery: async ({ repoId, query, page }) => {
        if (!query.includes('review-requested:@me')) {
          return { items: [] }
        }
        if (page === 1 && (repoId === 'repo-1' || repoId === 'repo-2')) {
          return {
            items: [
              makeRawItem(repoId, 'pr', 10, `${repoId} PR 10`, 1),
              makeRawItem(repoId, 'pr', 9, `${repoId} PR 9`, 2)
            ]
          }
        }
        if (page === 2) {
          await page2Gate
          if (repoId === 'repo-2' && failRepo2Page2) {
            return { items: [], error: 'Rate limit exceeded' }
          }
          // repo-1 returns a full page 2 (2 items -> advances to page 3) while repo-2 fails page 2.
          return repoId === 'repo-1'
            ? {
                items: [
                  makeRawItem(repoId, 'pr', 8, `${repoId} PR 8`, 3),
                  makeRawItem(repoId, 'pr', 7, `${repoId} PR 7`, 4)
                ]
              }
            : { items: [makeRawItem(repoId, 'pr', 8, `${repoId} PR 8`, 3)] }
        }
        if (page === 3 && repoId === 'repo-1') {
          return { items: [makeRawItem(repoId, 'pr', 6, `${repoId} PR 6`, 5)] }
        }
        return { items: [] }
      }
    })

    const harness = createForYouHarness({ repos, client })
    try {
      harness.mount()
      await flushStreams(harness.model)
      expect(harness.model().streamsHasMore).toBe(true)

      sent.length = 0
      // Launch two concurrent loadMore calls before page 2 resolves: only 1 set of RPCs (2 repos) must go out.
      let p1!: Promise<void>
      let p2!: Promise<void>
      act(() => {
        p1 = harness.model().loadMoreTaskStreams()
        p2 = harness.model().loadMoreTaskStreams()
      })
      await tick()
      expect(harness.model().streamsLoadingMore).toBe(true)
      releasePage2()
      await act(async () => {
        await Promise.all([p1, p2])
      })

      expect(sent).toHaveLength(2)
      expect(harness.model().streamsLoadingMore).toBe(false)
      // repo-1 succeeded and appended PR 8; repo-2 failed and stays retryable.
      const titlesAfterPartial = forYouSections(harness.model().streamRows, '').review.map(
        (i) => i.title
      )
      expect(titlesAfterPartial).toContain('repo-1 PR 8')
      expect(titlesAfterPartial).not.toContain('repo-2 PR 8')
      expect(harness.model().streamCanRetryLoadMore).toBe(true)
      expect(harness.model().streamNotice).toContain('Rate limit exceeded')
      expect(harness.model().streamsHasMore).toBe(true)

      // Zero-match search keeps Clear search visible with Retry as secondary action.
      const searchRetryEl = renderMobileTasksListState(
        buildPresentationStub(harness.model(), 'nonexistent'),
        0,
        0
      )
      expect(typeof searchRetryEl?.props.onClear).toBe('function')
      expect(searchRetryEl?.props.message).toContain('Rate limit exceeded')
      expect(searchRetryEl?.props.secondaryAction?.label).toBe('Retry')

      // Auto loadMore is blocked while in retry state (prevents FlatList onEndReached retry loops).
      sent.length = 0
      await act(async () => {
        await harness.model().loadMoreTaskStreams()
      })
      expect(sent).toEqual([])

      // Explicit retry fetches ONLY failed repo-2 page 2 with wakeWslDistro: true (NOT repo-1 page 3!).
      failRepo2Page2 = false
      await act(async () => {
        await harness.model().retryLoadMoreTaskStreams()
      })

      expect(sent).toHaveLength(1)
      expect(sent[0]?.params).toMatchObject({
        repo: 'id:repo-2',
        page: 2,
        limit: 2,
        wakeWslDistro: true
      })
      expect(forYouSections(harness.model().streamRows, '').review.map((i) => i.title)).toContain(
        'repo-2 PR 8'
      )
      expect(harness.model().streamCanRetryLoadMore).toBe(false)
      expect(harness.model().streamNotice).toBe('')
      // repo-1 still has page 3 pending; next loadMore fetches ONLY repo-1 page 3 without wakeWslDistro.
      expect(harness.model().streamsHasMore).toBe(true)
      sent.length = 0
      await act(async () => {
        await harness.model().loadMoreTaskStreams()
      })
      expect(sent).toHaveLength(1)
      expect(sent[0]?.params).toMatchObject({ repo: 'id:repo-1', page: 3, limit: 2 })
      expect(sent[0]?.params?.wakeWslDistro).toBeUndefined()
      expect(forYouSections(harness.model().streamRows, '').review.map((i) => i.title)).toContain(
        'repo-1 PR 6'
      )
      expect(harness.model().streamsHasMore).toBe(false)
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('discards stale page-2 results when invalidated or disconnected mid-flight and strips pagination on persist', async () => {
    const repos = makeRepos(50) // perRepoLimit = 2
    const sent: RecordedCall[] = []
    let releasePage2!: () => void
    let page2Gate = new Promise<void>((resolve) => {
      releasePage2 = resolve
    })

    const client = makeClient({
      sent,
      onGitHubQuery: async ({ repoId, query, page }) => {
        if (!query.includes('review-requested:@me') || repoId !== 'repo-1') {
          return { items: [] }
        }
        if (page === 1) {
          return {
            items: [
              makeRawItem(repoId, 'pr', 10, 'PR 10', 1),
              makeRawItem(repoId, 'pr', 9, 'PR 9', 2)
            ]
          }
        }
        if (page === 2) {
          await page2Gate
          return { items: [makeRawItem(repoId, 'pr', 8, 'Stale PR 8', 3)] }
        }
        return { items: [] }
      }
    })

    const harness = createForYouHarness({ repos, client })
    try {
      harness.mount()
      await flushStreams(harness.model)

      // Verify persisted snapshot strips transient pagination and passes schema validation.
      const reviewStream = taskStreams({
        tab: 'for-you',
        state: 'open',
        sources: ['github'],
        searchText: '',
        repoKey: '',
        gitlabInbox: null,
        jiraSite: null,
        linearWorkspace: null,
        linearTeamKey: ''
      })[0]!
      const cached = harness.queryClient.getQueryData<TaskListSnapshot>(
        taskStreamKey('host-1', reviewStream.params)
      )
      expect(cached?.pagination).toEqual({ perRepoLimit: 2, nextPageByRepo: { 'repo-1': 1 } })
      const persist = taskStreamStorage.persist!
      const stripped = persist.strip!(cached!)
      expect('pagination' in stripped).toBe(false)
      expect(persist.dataSchema.safeParse(JSON.parse(JSON.stringify(stripped))).success).toBe(true)

      // Start page 2, then invalidate mid-flight: stale page-2 item must NOT enter the cache,
      // and streamsHasMore must immediately drop to false so Show more is never a dead button.
      let loadPromise!: Promise<void>
      act(() => {
        loadPromise = harness.model().loadMoreTaskStreams()
      })
      await tick()
      act(() => {
        harness.model().invalidateTaskStreams({ provider: 'github' })
      })
      expect(harness.model().streamsHasMore).toBe(false)
      releasePage2()
      await act(async () => {
        await loadPromise
      })
      expect(harness.model().streamsHasMore).toBe(false)
      expect(
        forYouSections(harness.model().streamRows, '').review.map((i) => i.title)
      ).not.toContain('Stale PR 8')

      // Re-refresh so pagination is live again, then disconnect mid-flight: stale page-2 item must be discarded.
      page2Gate = new Promise<void>((resolve) => {
        releasePage2 = resolve
      })
      await act(async () => {
        await harness.model().refreshTaskStreams()
      })
      expect(harness.model().streamsHasMore).toBe(true)

      act(() => {
        loadPromise = harness.model().loadMoreTaskStreams()
      })
      await tick()
      harness.setConnState('disconnected')
      releasePage2()
      await act(async () => {
        await loadPromise
      })
      expect(
        forYouSections(harness.model().streamRows, '').review.map((i) => i.title)
      ).not.toContain('Stale PR 8')
      expect(harness.model().streamsLoadingMore).toBe(false)
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('wires MobileTasksList onEndReached/footer on For you and admits new review rows while scrolled down', async () => {
    const repos = makeRepos(50) // perRepoLimit = 2
    const sent: RecordedCall[] = []
    const client = makeClient({
      sent,
      onGitHubQuery: ({ repoId, query, page }) => {
        if (repoId !== 'repo-1') {
          return { items: [] }
        }
        if (query.includes('review-requested:@me')) {
          if (page === 1) {
            return {
              items: [
                makeRawItem(repoId, 'pr', 10, 'Review PR 10', 1),
                makeRawItem(repoId, 'pr', 9, 'Review PR 9', 2)
              ]
            }
          }
          if (page === 2) {
            return { items: [makeRawItem(repoId, 'pr', 8, 'Review PR 8', 3)] }
          }
        }
        if (query.includes('assignee:@me') && page === 1) {
          return { items: [makeRawItem(repoId, 'issue', 50, 'Assigned Issue 50', 1)] }
        }
        return { items: [] }
      }
    })

    const harness = createForYouHarness({ repos, client })
    let listTree: ReactTestRenderer | null = null
    try {
      harness.mount()
      await flushStreams(harness.model)

      act(() => {
        listTree = create(
          createElement(MobileTasksList, {
            model: buildPresentationStub(harness.model()),
            bottomBarHeight: 0
          })
        )
      })
      const flatList = listTree!.root.find((node) => String(node.type) === 'FlatList')
      expect(typeof flatList.props.onEndReached).toBe('function')
      const footerButton = listTree!.root.find((node) => String(node.type) === 'MobileStateButton')
      expect(footerButton.props.label).toBe('Show more')

      // Scroll down past AT_TOP so steady-entries anchor is active below the review section (on Assigned Issue 50).
      act(() => {
        flatList.props.onScroll({ nativeEvent: { contentOffset: { y: 120 } } })
      })

      // Trigger onEndReached -> loads page 2 of review (which inserts above Assigned Issue 50).
      await act(async () => {
        await flatList.props.onEndReached()
      })
      act(() => {
        listTree!.update(
          createElement(MobileTasksList, {
            model: buildPresentationStub(harness.model()),
            bottomBarHeight: 0
          })
        )
      })

      const data: unknown = flatList.props.data
      const renderedTitles = (Array.isArray(data) ? data : [])
        .filter(
          (entry): entry is Extract<TaskListEntry, { type: 'item' }> =>
            isRecord(entry) && entry.type === 'item'
        )
        .map((e) => e.item.title)
      // Review PR 8 must appear immediately despite scrolled=true and Assigned Issue 50 below it!
      expect(renderedTitles).toEqual([
        'Review PR 10',
        'Review PR 9',
        'Review PR 8',
        'Assigned Issue 50'
      ])
      expect(flatList.props.onEndReached).toBeUndefined()
    } finally {
      act(() => listTree?.unmount())
      harness.unmount()
      harness.queryClient.clear()
    }
  })
})
