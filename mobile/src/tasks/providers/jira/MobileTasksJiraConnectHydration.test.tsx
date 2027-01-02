import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createElement,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JiraSite, JiraSiteSelection } from '#shared/jira/jira-types'
import { isJiraAccessRefused } from '#shared/jira/jira-site-access'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY } from '#shared/work-items/task-source-runtime-capabilities'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { TasksSupportState } from '../../mobile-tasks-provider-detail-types'
import type { TaskResumeState } from '../../mobile-tasks-view-state-types'
import { MOBILE_TASKS_CAPABILITY } from '../../screen-state/mobile-tasks-capability'
import type { ClientSettingsActionsModel } from '../../screen-state/use-mobile-tasks-client-settings-actions'
import { useMobileTasksRuntimeHydration } from '../../screen-state/use-mobile-tasks-runtime-hydration'
import { selectMobileTasksJiraSite } from '../../screen/mobile-tasks-filter-selection'
import {
  bindTrackerAccount,
  type TrackerAccountBinding
} from '../../task-list/tracker-account-host'
import { useMobileTasksProviderLoadActions } from '../../task-list/use-mobile-tasks-provider-load-actions'
import { renderMobileTasksJiraConnectDrawer } from './MobileTasksJiraConnectDrawer'
import type { JiraAccountBinding, MobileJiraConnection } from './jira-mobile-connection'
import { useMobileJiraConnectionState } from './use-mobile-jira-connection-state'

vi.mock('../../../components/sheets/ConfirmModal', () => ({
  ConfirmModal: (props: Record<string, unknown>) => createElement('ConfirmModal', props)
}))
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: vi.fn() },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) },
  View: ({ children }: { children?: ReactNode }) => createElement('View', null, children)
}))
vi.mock('../../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({
    visible,
    dismissible,
    children
  }: {
    visible: boolean
    dismissible?: boolean
    children: ReactNode
  }) => createElement('BottomDrawer', { visible, dismissible }, visible ? children : null)
}))
vi.mock('../../../components/composer-input/TextField', () => ({
  TextField: (props: Record<string, unknown>) => createElement('TextField', props)
}))
vi.mock('../../../components/list/ListGroup', () => ({
  ListGroup: ({ children }: { children?: ReactNode }) => createElement('ListGroup', null, children),
  ListRow: (props: Record<string, unknown>) => createElement('ListRow', props)
}))
vi.mock('../../../components/host-connection/RouteOfflineBanner', () => ({
  RouteOfflineBanner: () => null
}))
vi.mock('../../../components/nav-bar/SheetHeader', () => ({
  SheetHeader: (props: Record<string, unknown>) => createElement('SheetHeader', props)
}))
vi.mock('../../../settings/settings-screen-frame', () => ({
  SettingsNote: ({ children, error }: { children: ReactNode; error?: boolean }) =>
    createElement('SettingsNote', { error }, children),
  SettingsSection: ({ children }: { children: ReactNode }) =>
    createElement('SettingsSection', null, children)
}))
vi.mock('../../../platform/external-links/external-link', () => ({
  openExternalLink: vi.fn()
}))

const CAPS = [
  MOBILE_TASKS_CAPABILITY,
  MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY,
  JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY
]

function makeSite(id: string, email: string, accessRefused = false): JiraSite {
  return {
    id,
    siteUrl: `https://${id}.atlassian.net`,
    displayName: id,
    email,
    accountId: `acc-${id}`,
    authType: 'cloud',
    accessRefused
  }
}

const SITE_A = makeSite('site-a', 'a@acme.com', true)
const SITE_B = makeSite('site-b', 'b@acme.com')
const SITE_C = makeSite('site-c', 'c@acme.com')
const SITE_D = makeSite('site-d', 'd@acme.com')

const TYPED_SITE_URL = 'site-a.atlassian.net'
const TYPED_EMAIL = 'replacement@acme.com'
const TYPED_TOKEN = 'jira-replacement-token'

const RECONNECT_RPC_METHODS = [
  'jira.status',
  'linear.status',
  'preflight.check',
  'settings.get',
  'status.get',
  'ui.get'
]

type ComputerState = {
  runtimeId: string
  trackerAccountHost: string
  jira: {
    connected: boolean
    sites: JiraSite[]
    selectedSiteId: JiraSiteSelection | null
    activeSiteId?: string | null
    credentialError?: string
  }
  onJiraConnect?: (state: ComputerState, params: unknown) => unknown
}

function createSyntheticComputer(initial: Partial<ComputerState> = {}) {
  const state: ComputerState = {
    runtimeId: initial.runtimeId ?? 'runtime-a',
    trackerAccountHost: initial.trackerAccountHost ?? 'local',
    jira: initial.jira ?? {
      connected: true,
      sites: [SITE_A, SITE_B],
      selectedSiteId: SITE_B.id,
      activeSiteId: SITE_B.id
    },
    onJiraConnect: initial.onJiraConnect
  }
  let connState: ConnectionState = 'connected'
  let generation = 1
  let lastConnectedAt = 1_000
  const sent: { method: string; params: unknown }[] = []

  const client: RpcClient = {
    sendRequest: vi.fn(async (method: string, params?: unknown) => {
      if (connState !== 'connected') {
        throw new Error('Connection lost')
      }
      sent.push({ method, params })
      const reply = (result: unknown): RpcResponse => ({
        id: `rpc-${sent.length}`,
        ok: true,
        result,
        _meta: { runtimeId: state.runtimeId }
      })
      if (method === 'status.get') {
        return reply({
          capabilities: CAPS,
          hostPlatform: 'darwin',
          runtimeId: state.runtimeId
        })
      }
      if (method === 'settings.get') {
        return reply({
          settings: {
            trackerAccountHost: state.trackerAccountHost,
            visibleTaskProviders: ['github', 'linear', 'jira']
          }
        })
      }
      if (method === 'ui.get') {
        return reply({ ui: {} })
      }
      if (method === 'preflight.check') {
        return reply({ gh: { installed: true }, glab: { installed: false } })
      }
      if (method === 'linear.status') {
        return reply({ connected: false })
      }
      if (method === 'jira.status') {
        return reply({
          connected: state.jira.connected,
          sites: state.jira.sites.map((site) => ({ ...site })),
          selectedSiteId: state.jira.selectedSiteId,
          activeSiteId: state.jira.activeSiteId,
          ...(state.jira.credentialError ? { credentialError: state.jira.credentialError } : {})
        })
      }
      if (method === 'jira.connect') {
        if (state.onJiraConnect) {
          return reply(await state.onJiraConnect(state, params))
        }
        state.jira = {
          ...state.jira,
          connected: true,
          sites: state.jira.sites.map((site) =>
            site.id === SITE_A.id ? { ...site, accessRefused: false } : site
          ),
          selectedSiteId: SITE_A.id,
          activeSiteId: SITE_A.id
        }
        return reply({ ok: true })
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    }),
    subscribe: vi.fn(() => () => {}),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => connState,
    getGeneration: () => generation,
    getLastConnectedAt: () => lastConnectedAt,
    getReconnectAttempt: () => 0,
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }

  return {
    client,
    state,
    sent,
    setOnline(online: boolean) {
      if (online) {
        connState = 'connected'
        generation += 1
        lastConnectedAt += 1_000
      } else {
        connState = 'disconnected'
      }
    },
    countCalls(method: string) {
      return sent.filter((call) => call.method === method).length
    }
  }
}

type HarnessControls = {
  jiraConnection: MobileJiraConnection
  showJiraConnect: boolean
  taskStateHydrated: boolean
  tasksSupported: boolean
  taskUiReady: boolean
  error: string
  pickJiraSite: (siteId: string) => void
  openJiraConnect: () => void
  retryTasksHydration: () => void
}

const noop = () => {}

type HarnessProps = {
  hostId: string
  client: RpcClient
  connState: ConnectionState
  controlsRef: { current: HarnessControls | null }
}

function TasksConnectHarness({ hostId, client, connState, controlsRef }: HarnessProps) {
  const clientRef = useRef<RpcClient | null>(client)
  useLayoutEffect(() => {
    clientRef.current = client
  }, [client])

  const [jiraConnection, setJiraConnection] = useMobileJiraConnectionState(client, connState)
  const jiraStatusRequestIdRef = useRef(0)
  const jiraAccountBindingRef = useRef<JiraAccountBinding | null>(null)
  const linearAccountBindingRef = useRef<TrackerAccountBinding | null>(null)
  const defaultLinearTeamSelectionRef = useRef<string[] | null>(null)
  const taskResumeRef = useRef<TaskResumeState>({})

  const [showJiraConnect, setShowJiraConnect] = useState(false)
  const [, setShowFilterSheet] = useState(false)
  const [error, setError] = useState('')
  const [taskStateHydrated, setTaskStateHydrated] = useState(false)
  const [tasksSupportState, setTasksSupportState] = useState<TasksSupportState>({
    kind: 'unknown',
    client: null
  })

  const tasksSupported =
    connState === 'connected' &&
    client != null &&
    tasksSupportState.kind === 'supported' &&
    tasksSupportState.client === client
  const taskUiReady = tasksSupported && taskStateHydrated

  const bindJiraAccountHost = useCallback(() => {
    jiraAccountBindingRef.current = {
      ...bindTrackerAccount(client, CAPS, hostId),
      openingSelection: jiraConnection.selection
    }
  }, [client, hostId, jiraConnection.selection])

  const settingsModel = {
    appliedQuery: '',
    client,
    clientRef,
    connState,
    defaultLinearTeamSelectionRef,
    githubKind: 'issues' as const,
    hostCapabilities: CAPS,
    hostId,
    jiraAccountBindingRef,
    jiraConnection,
    jiraStatusRequestIdRef,
    keepSettings: noop,
    linearAccountBindingRef,
    resetGitHubItemsState: noop,
    setError,
    setGithubMissing: noop,
    setGitlabMissing: noop,
    setItems: noop,
    setJiraConnection,
    setLinearApiKeyDraft: noop,
    setLinearConnectError: noop,
    setLinearConnectState: noop,
    setLinearConnected: noop,
    setLinearFilter: noop,
    setLinearNeedsReconnect: noop,
    setLinearStatusPickerItem: noop,
    setLinearTeams: noop,
    setLinearWorkspaces: noop,
    setMergeMethodTaskItem: noop,
    setPendingHostedMerge: noop,
    setPendingHostedStateChange: noop,
    setRuntimeTaskSettings: noop,
    setSelectedLinearTeamIds: noop,
    setSelectedLinearWorkspaceId: noop,
    setSelectedRepoIds: noop,
    setShowCreateTargetPicker: noop,
    setShowCreateTask: noop,
    setShowFilterSheet,
    setShowJiraConnect,
    setShowLinearConnect: noop,
    setTaskStateHydrated,
    setTasksSupportState,
    setTrustedOrcaHooks: noop,
    setVisibleProviders: noop,
    showJiraConnect,
    showLinearConnect: false,
    taskResumeRef,
    taskUiReady,
    tasksSupported
  } as unknown as ClientSettingsActionsModel

  const hydration = useMobileTasksRuntimeHydration(
    settingsModel,
    { closeOrcaYamlTrustPrompt: noop, closeWorkspaceCreation: noop },
    {
      closeBoardPickers: noop,
      setGithubProjectHiddenFieldIdsByView: noop,
      setGithubProjectSettings: noop,
      setGithubProjectTable: noop
    },
    { closeProjectRow: noop, setProjectRepoNotInOrca: noop },
    { setActionItem: () => 0 }
  )

  const actions = useMobileTasksProviderLoadActions(hydration)

  controlsRef.current = {
    jiraConnection,
    showJiraConnect,
    taskStateHydrated,
    tasksSupported,
    taskUiReady,
    error,
    pickJiraSite: (siteId: string) => {
      selectMobileTasksJiraSite({ setJiraConnection } as never, siteId)
    },
    openJiraConnect: () => {
      setError('')
      bindJiraAccountHost()
      setShowJiraConnect(true)
    },
    retryTasksHydration: hydration.retryTasksHydration
  }

  return createElement(
    'TasksHarnessRoot',
    null,
    createElement(
      'JiraDrawerSlot',
      null,
      renderMobileTasksJiraConnectDrawer({
        ...actions,
        setError,
        setShowFilterSheet,
        setShowJiraConnect,
        showJiraConnect
      })
    )
  )
}

const activeCleanups: Array<() => void> = []
afterEach(() => {
  while (activeCleanups.length > 0) {
    activeCleanups.pop()?.()
  }
})

async function flushUntil(predicate: () => boolean, label: string): Promise<void> {
  for (let tick = 0; tick < 40; tick += 1) {
    if (predicate()) {
      return
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

async function mountHarness(initial?: Partial<ComputerState>) {
  const computer = createSyntheticComputer(initial)
  const queryClient = new QueryClient()
  const controlsRef: { current: HarnessControls | null } = { current: null }
  let hostId = 'desktop-a'
  let client = computer.client
  let connState: ConnectionState = 'connected'
  let renderer: ReactTestRenderer | null = null

  const renderElement = () =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(TasksConnectHarness, { hostId, client, connState, controlsRef })
    )

  act(() => {
    renderer = create(renderElement())
  })
  activeCleanups.push(() => {
    if (renderer) {
      const current = renderer
      renderer = null
      act(() => current.unmount())
    }
    queryClient.clear()
  })

  const state = () => {
    if (!controlsRef.current) {
      throw new Error('Harness not mounted')
    }
    return controlsRef.current
  }

  const slot = () => renderer!.root.find((node) => String(node.type) === 'JiraDrawerSlot')
  const jiraDrawer = () => slot().find((node) => String(node.type) === 'BottomDrawer')
  const jiraTextFields = () => slot().findAll((node) => String(node.type) === 'TextField')
  const jiraSheetHeader = () => slot().find((node) => String(node.type) === 'SheetHeader')

  const waitForHydration = async (
    target: ReturnType<typeof createSyntheticComputer>,
    minJiraCalls: number,
    minLinearCalls: number
  ) => {
    await flushUntil(
      () =>
        state().taskStateHydrated &&
        state().tasksSupported &&
        target.countCalls('jira.status') >= minJiraCalls &&
        target.countCalls('linear.status') >= minLinearCalls,
      'hydration and jira.status/linear.status completion'
    )
    // Drain the promise `.then(...)` attached after `readTaskJiraStatus` resolves.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }

  await waitForHydration(computer, 1, 1)

  return {
    computer,
    state,
    jiraDrawerVisible: () => Boolean(jiraDrawer().props.visible),
    jiraDraftDirty: () => !jiraDrawer().props.dismissible,
    jiraFieldValues: () => jiraTextFields().map((node) => String(node.props.value)),
    jiraSavedNotice: () => slot().findAll((node) => String(node.type) === 'ConfirmModal')[0]?.props,
    pickSiteAOpenFormAndType(
      fields: [string, string, string] = [TYPED_SITE_URL, TYPED_EMAIL, TYPED_TOKEN]
    ) {
      act(() => {
        state().pickJiraSite(SITE_A.id)
      })
      expect(state().jiraConnection.selection).toBe(SITE_A.id)
      expect(state().jiraConnection.sitePicked).toBe(true)
      expect(
        isJiraAccessRefused(state().jiraConnection.sites, state().jiraConnection.selection)
      ).toBe(true)

      act(() => {
        state().openJiraConnect()
      })
      expect(Boolean(jiraDrawer().props.visible)).toBe(true)

      const inputs = jiraTextFields()
      expect(inputs).toHaveLength(3)
      act(() => {
        inputs[0]!.props.onChangeText(fields[0])
        inputs[1]!.props.onChangeText(fields[1])
        inputs[2]!.props.onChangeText(fields[2])
      })
      expect(jiraTextFields().map((node) => String(node.props.value))).toEqual(fields)
    },
    editJiraField(index: 0 | 1 | 2, value: string) {
      act(() => {
        jiraTextFields()[index]!.props.onChangeText(value)
      })
    },
    async submitJiraForm() {
      await act(async () => {
        await jiraSheetHeader().props.trailing.onPress()
      })
    },
    disconnect() {
      computer.setOnline(false)
      connState = 'disconnected'
      act(() => {
        renderer!.update(renderElement())
      })
    },
    async reconnect() {
      const nextJira = computer.countCalls('jira.status') + 1
      const nextLinear = computer.countCalls('linear.status') + 1
      computer.setOnline(true)
      connState = 'connected'
      act(() => {
        renderer!.update(renderElement())
      })
      await waitForHydration(computer, nextJira, nextLinear)
    },
    async retryTasksHydration() {
      const nextJira = computer.countCalls('jira.status') + 1
      const nextLinear = computer.countCalls('linear.status') + 1
      act(() => {
        state().retryTasksHydration()
      })
      await waitForHydration(computer, nextJira, nextLinear)
    },
    async switchPairedComputer(
      nextHostId: string,
      nextComputer: ReturnType<typeof createSyntheticComputer>
    ) {
      hostId = nextHostId
      client = nextComputer.client
      connState = 'connected'
      act(() => {
        renderer!.update(renderElement())
      })
      await waitForHydration(nextComputer, 1, 1)
    }
  }
}

describe('MobileTasksJiraConnect hydration and reconnect state', () => {
  it.each([
    {
      name: 'reconnect with computer on working site B',
      selectedSiteId: SITE_B.id as JiraSiteSelection,
      run: async (h: Awaited<ReturnType<typeof mountHarness>>) => {
        h.disconnect()
        await h.reconnect()
      }
    },
    {
      name: 'reconnect with computer on All sites',
      selectedSiteId: 'all' as JiraSiteSelection,
      run: async (h: Awaited<ReturnType<typeof mountHarness>>) => {
        h.disconnect()
        await h.reconnect()
      }
    },
    {
      name: 'Tasks retry with no disconnect when computer is on site B',
      selectedSiteId: SITE_B.id as JiraSiteSelection,
      run: async (h: Awaited<ReturnType<typeof mountHarness>>) => {
        await h.retryTasksHydration()
      }
    },
    {
      name: 'two reconnects in a row (site B then All sites)',
      selectedSiteId: SITE_B.id as JiraSiteSelection,
      run: async (h: Awaited<ReturnType<typeof mountHarness>>) => {
        h.disconnect()
        await h.reconnect()
        h.computer.state.jira.selectedSiteId = 'all'
        h.disconnect()
        await h.reconnect()
      }
    },
    {
      name: 'unrelated sign-in on computer while form is open without sending',
      selectedSiteId: SITE_B.id as JiraSiteSelection,
      run: async (h: Awaited<ReturnType<typeof mountHarness>>) => {
        h.disconnect()
        h.computer.state.jira = {
          connected: true,
          sites: [SITE_A, SITE_B, SITE_D],
          selectedSiteId: SITE_D.id,
          activeSiteId: SITE_D.id
        }
        await h.reconnect()
      }
    }
  ])('keeps open form, typed values, and site A on $name', async ({ selectedSiteId, run }) => {
    const harness = await mountHarness({
      jira: {
        connected: true,
        sites: [SITE_A, SITE_B],
        selectedSiteId,
        activeSiteId: SITE_B.id
      }
    })
    harness.pickSiteAOpenFormAndType()

    await run(harness)

    expect({
      formOpen: harness.jiraDrawerVisible(),
      draftDirty: harness.jiraDraftDirty(),
      typedValues: harness.jiraFieldValues(),
      selectedSite: harness.state().jiraConnection.selection
    }).toEqual({
      formOpen: true,
      draftDirty: true,
      typedValues: [TYPED_SITE_URL, TYPED_EMAIL, TYPED_TOKEN],
      selectedSite: SITE_A.id
    })
  })

  it.each([
    {
      name: 'lost answer for new site C while site A stays refused closes form and adopts site C',
      fields: ['site-c.atlassian.net/jira/your-work?tab=1', 'C@ACME.COM', TYPED_TOKEN] as [
        string,
        string,
        string
      ],
      onJiraConnect: (state: ComputerState) => {
        state.jira = {
          connected: true,
          sites: [SITE_A, SITE_B, SITE_C],
          selectedSiteId: SITE_C.id,
          activeSiteId: SITE_C.id
        }
        throw markRpcDeliveryUnknown(new Error('Connection lost'))
      },
      editAfterSubmit: null as [0 | 1 | 2, string] | null,
      expected: {
        formOpen: false,
        draftDirty: false,
        typedValues: [] as string[],
        selectedSite: SITE_C.id
      }
    },
    {
      name: 'lost answer where submitted login was already usable stays open',
      fields: ['site-b.atlassian.net', SITE_B.email, TYPED_TOKEN] as [string, string, string],
      onJiraConnect: () => {
        throw markRpcDeliveryUnknown(new Error('Connection lost'))
      },
      editAfterSubmit: null as [0 | 1 | 2, string] | null,
      expected: {
        formOpen: true,
        draftDirty: true,
        typedValues: ['site-b.atlassian.net', SITE_B.email, TYPED_TOKEN],
        selectedSite: SITE_A.id
      }
    },
    {
      name: 'definite refusal followed by reconnect stays open even if computer now has login usable',
      fields: ['site-c.atlassian.net', SITE_C.email, TYPED_TOKEN] as [string, string, string],
      onJiraConnect: (state: ComputerState) => {
        state.jira = {
          connected: true,
          sites: [SITE_A, SITE_B, SITE_C],
          selectedSiteId: SITE_C.id,
          activeSiteId: SITE_C.id
        }
        return { ok: false, error: 'Invalid credentials' }
      },
      editAfterSubmit: null as [0 | 1 | 2, string] | null,
      expected: {
        formOpen: true,
        draftDirty: true,
        typedValues: ['site-c.atlassian.net', SITE_C.email, TYPED_TOKEN],
        selectedSite: SITE_A.id
      }
    },
    {
      name: 'edit after a lost answer stays open with edited text',
      fields: ['site-c.atlassian.net', SITE_C.email, TYPED_TOKEN] as [string, string, string],
      onJiraConnect: (state: ComputerState) => {
        state.jira = {
          connected: true,
          sites: [SITE_A, SITE_B, SITE_C],
          selectedSiteId: SITE_C.id,
          activeSiteId: SITE_C.id
        }
        throw markRpcDeliveryUnknown(new Error('Connection lost'))
      },
      editAfterSubmit: [1, 'edited@acme.com'] as [0 | 1 | 2, string],
      expected: {
        formOpen: true,
        draftDirty: true,
        typedValues: ['site-c.atlassian.net', 'edited@acme.com', TYPED_TOKEN],
        selectedSite: SITE_A.id
      }
    },
    {
      name: 'lost answer with unrelated sign-in on computer stays open',
      fields: ['site-c.atlassian.net', SITE_C.email, TYPED_TOKEN] as [string, string, string],
      onJiraConnect: (state: ComputerState) => {
        state.jira = {
          connected: true,
          sites: [SITE_A, SITE_B, SITE_D],
          selectedSiteId: SITE_D.id,
          activeSiteId: SITE_D.id
        }
        throw markRpcDeliveryUnknown(new Error('Connection lost'))
      },
      editAfterSubmit: null as [0 | 1 | 2, string] | null,
      expected: {
        formOpen: true,
        draftDirty: true,
        typedValues: ['site-c.atlassian.net', SITE_C.email, TYPED_TOKEN],
        selectedSite: SITE_A.id
      }
    }
  ])(
    'submit and reconnect recovery: $name',
    async ({ fields, onJiraConnect, editAfterSubmit, expected }) => {
      const harness = await mountHarness({ onJiraConnect })
      harness.pickSiteAOpenFormAndType(fields)

      await harness.submitJiraForm()
      expect(harness.jiraDrawerVisible()).toBe(true)

      if (editAfterSubmit) {
        harness.editJiraField(editAfterSubmit[0], editAfterSubmit[1])
      }

      harness.disconnect()
      await harness.reconnect()

      expect({
        formOpen: harness.jiraDrawerVisible(),
        draftDirty: harness.jiraDraftDirty(),
        typedValues: harness.jiraFieldValues(),
        selectedSite: harness.state().jiraConnection.selection
      }).toEqual(expected)
    }
  )

  it('control: switching to a different paired computer clears everything typed', async () => {
    const harness = await mountHarness()
    harness.pickSiteAOpenFormAndType()

    const computerB = createSyntheticComputer({
      runtimeId: 'runtime-b',
      jira: { connected: false, sites: [], selectedSiteId: null, activeSiteId: null }
    })
    await harness.switchPairedComputer('desktop-b', computerB)

    expect(harness.jiraDrawerVisible()).toBe(false)
    expect(harness.jiraDraftDirty()).toBe(false)

    act(() => {
      harness.state().openJiraConnect()
    })
    expect(harness.jiraDrawerVisible()).toBe(true)
    expect(harness.jiraFieldValues()).toEqual(['', '', ''])
  })

  it('control: a normal successful sign-in closes the form and adopts the newly saved site', async () => {
    const harness = await mountHarness({
      onJiraConnect: (state) => {
        state.jira = {
          connected: true,
          sites: [SITE_A, SITE_B, SITE_C],
          selectedSiteId: SITE_C.id,
          activeSiteId: SITE_C.id
        }
        return { ok: true }
      }
    })
    harness.pickSiteAOpenFormAndType(['site-c.atlassian.net', SITE_C.email, TYPED_TOKEN])

    await harness.submitJiraForm()

    expect(harness.jiraDrawerVisible()).toBe(false)
    expect(harness.jiraDraftDirty()).toBe(false)
    expect(harness.jiraSavedNotice()).toBeUndefined()
    expect(harness.state().jiraConnection.selection).toBe(SITE_C.id)
  })

  it('control: no-form reconnect keeps host selection and sends the exact same 6 RPCs as main', async () => {
    const harness = await mountHarness()
    expect(harness.state().jiraConnection.selection).toBe(SITE_B.id)
    act(() => {
      harness.state().pickJiraSite(SITE_A.id)
    })
    expect(harness.state().jiraConnection.selection).toBe(SITE_A.id)

    const beforeNoForm = harness.computer.sent.length
    harness.disconnect()
    await harness.reconnect()

    expect(harness.state().jiraConnection.selection).toBe(SITE_B.id)
    expect(
      harness.computer.sent
        .slice(beforeNoForm)
        .map((call) => call.method)
        .sort()
    ).toEqual(RECONNECT_RPC_METHODS)

    harness.pickSiteAOpenFormAndType()
    const beforeOpenForm = harness.computer.sent.length
    harness.disconnect()
    await harness.reconnect()

    expect(harness.state().jiraConnection.selection).toBe(SITE_A.id)
    expect(
      harness.computer.sent
        .slice(beforeOpenForm)
        .map((call) => call.method)
        .sort()
    ).toEqual(RECONNECT_RPC_METHODS)
  })
})
