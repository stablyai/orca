import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TaskProvider } from '../../../../src/shared/work-items/task-providers'
import type * as HostQueryPersistence from '../../query/host-query-persistence'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { MOBILE_TASKS_CAPABILITY } from '../screen-state/mobile-tasks-capability'
import { readKeptTaskHydration } from '../screen-state/task-queries'
import { useMobileTasksRuntimeHydration } from '../screen-state/use-mobile-tasks-runtime-hydration'
import { useMobileTasksProviderLoadActions } from './use-mobile-tasks-provider-load-actions'
import { useTaskStreams, type TaskStreamsModel } from './use-task-streams'

vi.mock('react-native', () => ({}))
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

function makeLinearIssue(workspaceId: string, teamId: string, identifier: string, title: string) {
  return {
    id: `${workspaceId}:${identifier}`,
    identifier,
    title,
    url: `https://linear.app/${workspaceId}/issue/${identifier}`,
    updatedAt: '2026-12-20T00:00:00Z',
    priority: 2,
    labels: [],
    state: { name: 'In Progress', type: 'started', color: '#f2c94c' },
    team: { id: teamId, name: teamId, key: identifier.split('-')[0] ?? 'ENG' },
    workspaceId,
    workspaceName: workspaceId
  }
}

const WS_A_ISSUE = makeLinearIssue('ws-a', 'team-a', 'ENG-1', 'Workspace A task')
const WS_B_ISSUE = makeLinearIssue('ws-b', 'team-b', 'OPS-2', 'Workspace B task')

const NOOP = () => {}
const EMPTY_REPOS = async () => []
const DISCONNECTED_JIRA = { connected: false, sites: [], selection: null, credentialError: null }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function makeRpcClient(
  sent: RecordedCall[],
  getDesktopWorkspaceId: () => string | null
): RpcClient {
  return {
    sendRequest: async (method, params): Promise<RpcResponse> => {
      const record = isRecord(params) ? params : undefined
      sent.push({ method, params: record })
      if (method === 'status.get') {
        return {
          id: String(sent.length),
          ok: true,
          result: { capabilities: [MOBILE_TASKS_CAPABILITY] }
        }
      }
      if (method === 'settings.get') {
        return { id: String(sent.length), ok: true, result: { visibleTaskProviders: ['linear'] } }
      }
      if (method === 'ui.get') {
        return { id: String(sent.length), ok: true, result: { ui: {} } }
      }
      if (method === 'preflight.check') {
        return { id: String(sent.length), ok: true, result: { glab: { installed: false } } }
      }
      if (method === 'jira.status') {
        return { id: String(sent.length), ok: true, result: { connected: false, sites: [] } }
      }
      if (method === 'linear.status') {
        return {
          id: String(sent.length),
          ok: true,
          result: {
            connected: true,
            selectedWorkspaceId: getDesktopWorkspaceId(),
            activeWorkspaceId: 'ws-a',
            workspaces: [
              { id: 'ws-a', organizationName: 'Alpha' },
              { id: 'ws-b', organizationName: 'Beta' }
            ]
          }
        }
      }
      if (method === 'linear.listTeams') {
        return { id: String(sent.length), ok: true, result: [] }
      }
      if (method === 'linear.listIssues') {
        const workspaceId = record?.workspaceId
        // Mirrors desktop getClients + resolveWorkspaceId: 'all' fans out, omitted/undefined falls back to active workspace (ws-a).
        const items =
          workspaceId === 'all'
            ? [WS_A_ISSUE, WS_B_ISSUE]
            : workspaceId === 'ws-b'
              ? [WS_B_ISSUE]
              : [WS_A_ISSUE]
        return { id: String(sent.length), ok: true, result: { items } }
      }
      return { id: String(sent.length), ok: true, result: null }
    },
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

function useLinearBaseInput(
  client: RpcClient,
  initialWorkspaceId: string | null,
  hydrateFromScratch: boolean,
  onSetWorkspace?: (setter: (next: string | null) => void) => void
) {
  const [items, setItems] = useState<TaskItem[]>([])
  const [selectedRepoIds, setSelectedRepoIds] = useState<Set<string>>(() => new Set())
  const [selectedLinearTeamIds, setSelectedLinearTeamIds] = useState<Set<string>>(() => new Set())
  const [selectedLinearWorkspaceId, setSelectedLinearWorkspaceId] = useState<string | null>(
    initialWorkspaceId
  )
  const [linearConnected, setLinearConnected] = useState(!hydrateFromScratch)
  const [visibleProviders, setVisibleProviders] = useState<TaskProvider[]>(['linear'])
  const [taskStateHydrated, setTaskStateHydrated] = useState(!hydrateFromScratch)
  const [tasksSupportState, setTasksSupportState] = useState<{
    kind: 'unknown' | 'supported' | 'unsupported'
    client: RpcClient | null
  }>({ kind: hydrateFromScratch ? 'unknown' : 'supported', client })
  onSetWorkspace?.(setSelectedLinearWorkspaceId)
  const clientRef = useRef<RpcClient | null>(client)
  const defaultLinearTeamSelectionRef = useRef<string[] | null>(null)
  const jiraAccountBindingRef = useRef(null)
  const linearAccountBindingRef = useRef(null)
  const jiraStatusRequestIdRef = useRef(0)
  const taskResumeRef = useRef({})
  const tasksSupported =
    tasksSupportState.kind === 'supported' && tasksSupportState.client === client

  return {
    appliedQuery: '',
    client,
    clientRef,
    connState: 'connected' as const,
    defaultLinearTeamSelectionRef,
    githubKind: 'issues' as const,
    hiddenSources: [] as const,
    hostCapabilities: null,
    hostId: 'host-1',
    items,
    jiraAccountBindingRef,
    jiraConnection: DISCONNECTED_JIRA,
    jiraStatusRequestIdRef,
    keepSettings: NOOP,
    linearAccountBindingRef,
    linearConnected,
    repoListEnsureLoaded: EMPTY_REPOS,
    resetGitHubItemsState: NOOP,
    resetWorkspaceCreateState: NOOP,
    selectedGitLabTodoRepoId: null,
    selectedLinearTeamIds,
    selectedLinearWorkspaceId,
    selectedRepoIds,
    setActionItem: NOOP,
    setDetailPayload: NOOP,
    setError: NOOP,
    setGithubProjectHiddenFieldIdsByView: NOOP,
    setGithubProjectSettings: NOOP,
    setGithubProjectTable: NOOP,
    setGitlabMissing: NOOP,
    setItems,
    setJiraConnection: NOOP,
    setLinearApiKeyDraft: NOOP,
    setLinearConnectError: NOOP,
    setLinearConnectState: NOOP,
    setLinearConnected,
    setLinearFilter: NOOP,
    setLinearStatusPickerItem: NOOP,
    setLinearTeams: NOOP,
    setLinearWorkspaces: NOOP,
    setMergeMethodProjectRow: NOOP,
    setMergeMethodTaskItem: NOOP,
    setOrcaYamlTrustPrompt: NOOP,
    setPendingGitHubProjectViewSelection: NOOP,
    setPendingHostedMerge: NOOP,
    setPendingHostedStateChange: NOOP,
    setPendingProjectGitHubMerge: NOOP,
    setProjectRepoNotInOrca: NOOP,
    setProjectRowDetail: NOOP,
    setProjectRowItem: NOOP,
    setRuntimeTaskSettings: NOOP,
    setSelectedLinearTeamIds,
    setSelectedLinearWorkspaceId,
    setSelectedRepoIds,
    setShowCreateTargetPicker: NOOP,
    setShowCreateTask: NOOP,
    setShowFilterSheet: NOOP,
    setShowGitHubProjectPicker: NOOP,
    setShowGitHubProjectViewPicker: NOOP,
    setShowJiraConnect: NOOP,
    setShowLinearConnect: NOOP,
    setTaskStateHydrated,
    setTasksSupportState,
    setTrustedOrcaHooks: NOOP,
    setVisibleProviders,
    taskResumeRef,
    taskState: 'open' as const,
    taskStateHydrated,
    taskUiReady: tasksSupported && taskStateHydrated,
    tasksSupported,
    tasksView: 'for-you' as const,
    visibleProviders
  }
}

function createLinearForYouHarness(options: {
  initialWorkspaceId: string | null
  hydrateFromScratch?: boolean
  desktopSelectedWorkspaceId?: string | null
}) {
  const sent: RecordedCall[] = []
  let desktopWorkspaceId: string | null = options.desktopSelectedWorkspaceId ?? 'all'
  const client = makeRpcClient(sent, () => desktopWorkspaceId)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let latest!: TaskStreamsModel
  let setWorkspace!: (next: string | null) => void

  function DirectHarness() {
    const baseInput = useLinearBaseInput(client, options.initialWorkspaceId, false, (setter) => {
      setWorkspace = setter
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of ProviderLoadActionsModel read by useMobileTasksProviderLoadActions and useTaskStreams.
    const providerActions = useMobileTasksProviderLoadActions(baseInput as never)
    latest = useTaskStreams(providerActions)
    return null
  }

  function HydratedHarness() {
    const baseInput = useLinearBaseInput(client, options.initialWorkspaceId, true, (setter) => {
      setWorkspace = setter
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests supply the slice of ClientSettingsActionsModel read by hydration, provider load actions, and useTaskStreams.
    const hydrated = useMobileTasksRuntimeHydration(baseInput as never)
    const providerActions = useMobileTasksProviderLoadActions(hydrated)
    latest = useTaskStreams(providerActions)
    return null
  }

  let root: ReactTestRenderer | null = null
  return {
    sent,
    queryClient,
    model: () => latest,
    setDesktopWorkspaceId: (next: string | null) => {
      desktopWorkspaceId = next
    },
    setWorkspace: (next: string | null) => {
      act(() => {
        setWorkspace(next)
      })
    },
    mount: () => {
      act(() => {
        root = create(
          <QueryClientProvider client={queryClient}>
            {options.hydrateFromScratch ? <HydratedHarness /> : <DirectHarness />}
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

async function flushStreams(model: () => TaskStreamsModel): Promise<void> {
  for (let step = 0; step < 50; step += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    if (model().taskStateHydrated && model().streamsSettled && !model().streamsReading) {
      return
    }
  }
  throw new Error('Timed out waiting for task streams to settle')
}

describe('useTaskStreams Linear workspace selection on For you (STA-32754)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('passes the selected Linear workspace on For you and separates stream cache keys across switches within 60s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const harness = createLinearForYouHarness({ initialWorkspaceId: 'ws-a' })
    try {
      harness.mount()
      await flushStreams(harness.model)

      const listCalls = () => harness.sent.filter((call) => call.method === 'linear.listIssues')
      expect(listCalls().at(-1)?.params).toEqual({
        filter: 'assigned',
        limit: 50,
        workspaceId: 'ws-a'
      })
      expect(
        harness.model().streamRows.flatMap((row) => row.items.map((item) => item.title))
      ).toEqual(['Workspace A task'])

      // Switch to ws-b immediately (< 60s): must not reuse ws-a's cached stream.
      harness.setWorkspace('ws-b')
      await flushStreams(harness.model)

      expect(listCalls().at(-1)?.params?.workspaceId).toBe('ws-b')
      expect(
        harness.model().streamRows.flatMap((row) => row.items.map((item) => item.title))
      ).toEqual(['Workspace B task'])

      // Switch to 'all' immediately (< 60s): must pass workspaceId: 'all' and return every workspace's rows.
      harness.setWorkspace('all')
      await flushStreams(harness.model)

      expect(listCalls().at(-1)?.params?.workspaceId).toBe('all')
      expect(
        harness.model().streamRows.flatMap((row) => row.items.map((item) => item.title))
      ).toEqual(['Workspace A task', 'Workspace B task'])
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })

  it('hydrates the selected Linear workspace before For you reads and keeps cached hydration synced on context reload', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const harness = createLinearForYouHarness({
      initialWorkspaceId: null,
      hydrateFromScratch: true,
      desktopSelectedWorkspaceId: 'all'
    })
    try {
      harness.mount()
      await flushStreams(harness.model)

      const listWorkspaces = new Set(
        harness.sent
          .filter((call) => call.method === 'linear.listIssues')
          .map((call) => call.params?.workspaceId)
      )
      expect(listWorkspaces).toEqual(new Set(['all']))
      expect(
        harness.model().streamRows.flatMap((row) => row.items.map((item) => item.title))
      ).toEqual(['Workspace A task', 'Workspace B task'])
      expect(
        readKeptTaskHydration(harness.queryClient, 'host-1').hydration?.linearWorkspaceId
      ).toBe('all')

      // Desktop-side switch picked up by loadLinearContext keeps the cached hydration workspace current for reconnects.
      harness.setDesktopWorkspaceId('ws-b')
      await act(async () => {
        await harness.model().loadLinearContext()
      })
      await flushStreams(harness.model)

      expect(
        readKeptTaskHydration(harness.queryClient, 'host-1').hydration?.linearWorkspaceId
      ).toBe('ws-b')
      expect(
        harness.model().streamRows.flatMap((row) => row.items.map((item) => item.title))
      ).toEqual(['Workspace B task'])
    } finally {
      harness.unmount()
      harness.queryClient.clear()
    }
  })
})
