import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, useRef, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { JiraSite, JiraSiteSelection } from '#shared/jira/jira-types'
import { JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY } from '#shared/work-items/task-source-runtime-capabilities'
import { RETRY_NOT_REPLAYABLE_CODE } from '#shared/orchestration/orchestration-retry-request-id'
import {
  readClientWriteAnswer,
  rememberClientWrite
} from '../../../../../src/main/runtime/rpc/methods/client-writes/client-write-answers'
import { LogicalClientCutoverError } from '../../../transport/connection/logical-client-cutover-error'
import { markRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import { MOBILE_TASKS_CAPABILITY } from '../../screen-state/mobile-tasks-capability'
import { useMobileTasksClientSettingsActions } from '../../screen-state/use-mobile-tasks-client-settings-actions'
import { useMobileTasksRouteAndItemState } from '../../screen-state/use-mobile-tasks-route-and-item-state'
import { useMobileTasksRuntimeHydration } from '../../screen-state/use-mobile-tasks-runtime-hydration'
import { selectMobileTasksJiraSite } from '../../screen/mobile-tasks-filter-selection'
import { bindTrackerAccount } from '../../task-list/tracker-account-host'
import { useMobileTasksProviderLoadActions } from '../../task-list/use-mobile-tasks-provider-load-actions'
import { renderMobileTasksJiraConnectDrawer } from './MobileTasksJiraConnectDrawer'
import { saveJiraAccount, type JiraAccountBinding } from './jira-mobile-connection'

vi.mock('../../../components/sheets/ConfirmModal', () => ({
  ConfirmModal: (props: Record<string, unknown>) => createElement('ConfirmModal', props)
}))

const spoken = vi.hoisted((): string[] => [])
vi.mock('react-native', () => ({
  AccessibilityInfo: { announceForAccessibility: (message: string) => spoken.push(message) },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    createElement('BottomDrawer', { visible }, visible ? children : null)
}))
vi.mock('../../../components/composer-input/TextField', () => ({
  TextField: (props: Record<string, unknown>) => createElement('TextField', props)
}))
vi.mock('../../../components/list/ListGroup', () => ({
  ListGroup: ({ children }: { children: ReactNode }) => createElement('ListGroup', null, children),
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

type Route = { hostId: string; client: unknown; state: string; hostCapabilities: string[] }
const route = vi.hoisted((): Route => ({
  hostId: 'desktop-a',
  client: null,
  state: 'connected',
  hostCapabilities: []
}))
vi.mock('expo-router', () => ({ useLocalSearchParams: () => ({ hostId: route.hostId }) }))
vi.mock('../../../navigation/route-handoff', () => ({ useRouteHandoff: () => null }))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => null }))
vi.mock('../../../transport/connection/host-client-hooks', () => ({ useHostClient: () => route }))
vi.mock('../../../transport/connection/client-context-connection-metrics', () => ({
  useHostConnectionInputs: () => ({ lastConnectedAt: 1 })
}))
vi.mock('../../../components/host-connection/host-protocol-gates-context', () => ({
  useHostProtocolGates: () => route
}))
vi.mock('../../repositories/use-host-repo-list', () => ({ useHostRepoList: () => null }))
vi.mock('../../repositories/use-task-host-repos', () => ({
  useTaskHostRepos: ({ desktopClient }: { desktopClient: unknown }) => ({
    client: desktopClient,
    repos: []
  })
}))

const CAPS = [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]

type JiraStatus = {
  sites: JiraSite[]
  selectedSiteId: JiraSiteSelection
  held?: Promise<unknown>
}

function writeIdOf(params: unknown): string | undefined {
  return typeof params === 'object' && params !== null && 'clientWriteId' in params
    ? String(params.clientWriteId)
    : undefined
}

function syntheticDesktop(state: {
  trackerAccountHost: string
  offline?: boolean
  jira?: JiraStatus
  /** What the phone gets back. */
  connect?: () => unknown
  /** What the computer does and remembers, whatever the phone gets back. */
  write?: () => Promise<unknown>
  asks?: number
}) {
  const host = { runtime: state, pairedDeviceId: 'phone' }
  const sent: { method: string; executionHost: unknown }[] = []
  const client: RpcClient = {
    sendRequest: vi.fn(
      async (method: string, params?: unknown, options?: unknown): Promise<RpcResponse> => {
        const envelope =
          typeof options === 'object' && options !== null && 'envelope' in options
            ? options.envelope
            : null
        const executionHost =
          typeof envelope === 'object' && envelope !== null && 'executionHost' in envelope
            ? envelope.executionHost
            : undefined
        sent.push({ method, executionHost })
        const reply = (result: unknown): RpcResponse => ({
          id: 'rpc-1',
          ok: true,
          result,
          _meta: { runtimeId: 'runtime-1' }
        })
        if (method === 'settings.get') {
          return reply({ settings: { trackerAccountHost: state.trackerAccountHost } })
        }
        if (method === 'jira.status') {
          if (state.offline) {
            throw new Error('Offline')
          }
          await state.jira?.held
          return reply({ connected: true, sites: [], ...state.jira })
        }
        if (method === 'status.get') {
          return reply({ capabilities: route.hostCapabilities })
        }
        if (method === 'jira.connect') {
          if (state.write) {
            void rememberClientWrite(method, writeIdOf(params), host, state.write)
          }
          return reply(state.connect ? await state.connect() : { ok: true })
        }
        if (method === 'clientWrite.answer') {
          state.asks = (state.asks ?? 0) + 1
          const answer = readClientWriteAnswer('jira.connect', writeIdOf(params) ?? '', host)
          return answer
            ? reply(await answer)
            : { id: 'rpc-1', ok: false, error: { code: RETRY_NOT_REPLAYABLE_CODE, message: '' } }
        }
        return reply({ ok: true })
      }
    ),
    subscribe: vi.fn(() => () => {}),
    updateTerminalSubscriptionViewport: vi.fn(),
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 1,
    onStateChange: () => () => {},
    notifyForeground: vi.fn(),
    close: vi.fn()
  }
  return { client, sent }
}

const DRAFT = ['acme.atlassian.net', 'dev@acme.com', 'jira-secret-token']

let tree: ReactTestRenderer | null = null
afterEach(() => {
  const shown = tree
  tree = null
  if (shown) {
    act(() => shown.unmount())
  }
})

type LiveSetup = {
  client: RpcClient
  shown: { open: boolean }
  binding: { current: JiraAccountBinding | null }
}

/** The drawer on the real Tasks refresh, so a moved or failed check comes from the hook itself. */
function LiveDrawer({ client, shown, binding }: LiveSetup) {
  const actions = useMobileTasksProviderLoadActions({
    appliedQuery: '',
    client,
    clientRef: useRef<RpcClient | null>(client),
    connState: 'connected',
    defaultLinearTeamSelectionRef: useRef(null),
    githubKind: 'issues',
    hostCapabilities: CAPS,
    hostId: 'desktop-a',
    keepSettings: () => {},
    jiraAccountBindingRef: binding,
    jiraConnection: {
      connected: false,
      sites: [],
      selection: null,
      credentialError: null,
      unavailableReason: null
    },
    setJiraConnection: () => {},
    jiraStatusRequestIdRef: useRef(0),
    setLinearConnected: () => {},
    setLinearNeedsReconnect: () => {},
    setLinearTeams: () => {},
    setLinearWorkspaces: () => {},
    setSelectedLinearTeamIds: () => {},
    setSelectedLinearWorkspaceId: () => {},
    taskUiReady: true,
    tasksSupported: true
  })
  return renderMobileTasksJiraConnectDrawer({
    ...actions,
    setShowFilterSheet: () => {},
    showJiraConnect: shown.open,
    setShowJiraConnect: () => {
      shown.open = false
    },
    setError: () => {}
  })
}

async function saveWithFailedRefresh() {
  spoken.length = 0
  const desktop = { trackerAccountHost: 'runtime:server-a', offline: true }
  const { client, sent } = syntheticDesktop(desktop)
  const binding: LiveSetup['binding'] = {
    current: { ...bindTrackerAccount(client, CAPS, 'desktop-a'), openingSelection: null }
  }
  const drawer = { client, shown: { open: true }, binding }
  const queries = { client: new QueryClient() }
  const draw = () => createElement(QueryClientProvider, queries, createElement(LiveDrawer, drawer))
  act(() => {
    tree = create(draw())
  })
  fillDraft(tree!)
  await act(async () => sheetHeader(tree!).props.trailing.onPress())
  expect(draftValues(tree!)).toEqual(['', '', ''])
  act(() => tree!.update(draw()))
  return { desktop, sent, binding }
}

function savedNotice() {
  return tree!.root.findAll((node) => String(node.type) === 'ConfirmModal')[0]?.props
}

function textFields(renderer: ReactTestRenderer) {
  return renderer.root.findAll((node) => String(node.type) === 'TextField')
}

function sheetHeader(renderer: ReactTestRenderer) {
  return renderer.root.find((node) => String(node.type) === 'SheetHeader')
}

function fillDraft(renderer: ReactTestRenderer, draft = DRAFT): void {
  const fields = textFields(renderer)
  act(() => draft.forEach((text, index) => fields[index]!.props.onChangeText(text)))
}

function draftValues(renderer: ReactTestRenderer): string[] {
  return textFields(renderer).map((node) => String(node.props.value))
}

describe('MobileTasksJiraConnectDrawer paired-host setup guard', () => {
  it('sends the token once, then says every failed check until one succeeds', async () => {
    const setup = await saveWithFailedRefresh()
    expect(setup.binding.current).toBeNull()
    expect(savedNotice()?.message).toBe("Couldn't refresh Jira yet.")
    for (const times of [1, 2]) {
      await act(async () => savedNotice()?.onConfirm())
      expect(savedNotice()?.message).toBe("Still couldn't refresh Jira.")
      expect(spoken).toEqual(Array(times).fill("Still couldn't refresh Jira."))
    }
    setup.desktop.offline = false
    await act(async () => savedNotice()?.onConfirm())
    expect(savedNotice()).toBeUndefined()
    const status = { method: 'jira.status', executionHost: 'runtime:server-a' }
    expect(setup.sent.filter((call) => call.method !== 'settings.get')).toEqual([
      { method: 'jira.connect', executionHost: 'runtime:server-a' },
      status,
      status,
      status,
      status
    ])
  })

  it.each([true, false])(
    'keeps the notice open when Tasks moved to another computer (saved one offline: %s)',
    async (offline) => {
      const { desktop } = await saveWithFailedRefresh()
      Object.assign(desktop, { trackerAccountHost: 'local', offline })
      await act(async () => savedNotice()?.onConfirm())
      const message = 'Jira is saved, but Tasks now uses another computer.'
      expect(savedNotice()).toMatchObject({ message, confirmLabel: 'Done', cancelLabel: null })
      expect(spoken).toEqual([message])
      act(() => savedNotice()?.onConfirm())
      expect(savedNotice()).toBeUndefined()
    }
  )

  it('does not report a saved account when the connect reply was lost', async () => {
    const { client } = syntheticDesktop({ trackerAccountHost: 'local' })
    client.sendRequest = async () => {
      throw new Error('Lost reply')
    }
    await expect(
      saveJiraAccount(
        client,
        { siteUrl: 'example.invalid', email: '', apiToken: 'dummy' },
        async () => {}
      )
    ).rejects.toThrow('Lost reply')
  })
})

const site = (id: string, accessRefused = false): JiraSite => ({
  id,
  siteUrl: `https://${id}.atlassian.net`,
  displayName: id,
  email: `${id}@acme.com`,
  accountId: id,
  authType: 'cloud',
  accessRefused
})
const REFUSED_A = site('a', true)
const B = site('b')
const C = site('c')
const C_DRAFT = ['c.atlassian.net/jira/your-work?tab=1', 'C@ACME.COM', 'replacement-token']
const A_DRAFT = ['a.atlassian.net', 'a@acme.com', 'replacement-token']
const B_DRAFT = ['b.atlassian.net', 'b@acme.com', 'replacement-token']

// Query answers land in microtasks, so one turn of the event loop settles every read.
notifyManager.setScheduler(queueMicrotask)

function useTasks() {
  const state = useMobileTasksRouteAndItemState()
  const tasksSupported =
    state.tasksSupportState.kind === 'supported' && state.tasksSupportState.client === state.client
  const model = {
    ...state,
    tasksSupported,
    setTaskStateHydrated: () => {},
    setRuntimeTaskSettings: () => {},
    setTrustedOrcaHooks: () => {},
    setLinearStatusPickerItem: () => {},
    taskUiReady: tasksSupported
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the projections left out are read by lists and boards, which this does not render.
  const settings = useMobileTasksClientSettingsActions(model as never)
  const noop = () => {}
  return useMobileTasksProviderLoadActions(
    useMobileTasksRuntimeHydration(
      settings,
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
  )
}

const settle = (run: () => unknown = () => {}) =>
  act(async () => {
    run()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

/** Tasks on its real state, binding, hydration and refresh, with Connect Jira open from refused site A. */
async function openFormFromRefusedA(draft = C_DRAFT) {
  let tasks!: ReturnType<typeof useTasks>
  function Tasks() {
    tasks = useTasks()
    return renderMobileTasksJiraConnectDrawer(tasks)
  }
  const desktop: Parameters<typeof syntheticDesktop>[0] & { jira: JiraStatus } = {
    trackerAccountHost: 'local',
    jira: { sites: [REFUSED_A, B], selectedSiteId: 'b' }
  }
  const queries = { client: new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } }) }
  const show = (next: Partial<Route>) =>
    settle(() => {
      Object.assign(route, next)
      const element = createElement(QueryClientProvider, queries, createElement(Tasks))
      if (tree) {
        tree.update(element)
      } else {
        tree = create(element)
      }
    })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: picking a site reads only setJiraConnection, which is the real one.
  const pick = (id: string) => act(() => selectMobileTasksJiraSite(tasks as never, id))
  const open = () =>
    settle(() => {
      tasks.bindJiraAccountHost()
      tasks.setShowJiraConnect(true)
    })
  await show({
    hostId: 'desktop-a',
    client: syntheticDesktop(desktop).client,
    state: 'connected',
    hostCapabilities: [...CAPS, MOBILE_TASKS_CAPABILITY, JIRA_MOBILE_CONNECT_RUNTIME_CAPABILITY]
  })
  pick('a')
  await open()
  fillDraft(tree!, draft)
  return {
    desktop,
    pick,
    open,
    holdStatus: () => {
      const held = Promise.withResolvers<unknown>()
      desktop.jira = { ...desktop.jira, held: held.promise }
      return { release: () => held.resolve(null) }
    },
    shown: () => ({ draft: draftValues(tree!), site: tasks.jiraConnection.selection }),
    submit: () => settle(() => void sheetHeader(tree!).props.trailing.onPress()),
    cancel: () => settle(() => sheetHeader(tree!).props.leading.onPress()),
    check: () => settle(() => tasks.refreshJiraConnection()),
    retry: () => settle(() => tasks.retryTasksHydration()),
    reconnect: async () => {
      await show({ state: 'disconnected' })
      await show({ state: 'connected' })
    },
    replaceConnection: () => show({ client: syntheticDesktop(desktop).client }),
    switchComputer: () =>
      show({
        hostId: 'desktop-b',
        client: syntheticDesktop({ trackerAccountHost: 'local' }).client
      })
  }
}

const loseAnswer = () => {
  throw markRpcDeliveryUnknown(new Error('Connection lost'))
}
const loseToPathMove = () => {
  throw new LogicalClientCutoverError()
}
const CLOSED: string[] = []

function errorLine(): string | undefined {
  return tree!.root.findAll(
    (node) => String(node.type) === 'SettingsNote' && node.props.error === true
  )[0]?.props.children
}

/** C's sign-in, still running on the computer after the phone lost its answer. */
async function loseRunningSignIn(how: 'path move' | 'drop') {
  const form = await openFormFromRefusedA()
  const write = Promise.withResolvers<unknown>()
  form.desktop.write = () => write.promise
  form.desktop.connect = how === 'drop' ? loseAnswer : loseToPathMove
  await form.submit()
  if (how === 'drop') {
    await form.replaceConnection()
  }
  expect(form.shown()).toEqual({ draft: C_DRAFT, site: 'a' })
  return {
    ...form,
    save: () =>
      settle(() => {
        form.desktop.jira = { sites: [REFUSED_A, B, C], selectedSiteId: 'c' }
        write.resolve({ ok: true })
      }),
    refuse: (error: string) => settle(() => write.resolve({ ok: false, error }))
  }
}

describe('an open Connect Jira form keeps the typed token and picked site', () => {
  it('through reconnects and a Tasks retry, until Cancel', async () => {
    const form = await openFormFromRefusedA()
    const kept = { draft: C_DRAFT, site: 'a' }
    await form.reconnect()
    expect(form.shown()).toEqual(kept)
    form.desktop.jira = { sites: [REFUSED_A, B, C], selectedSiteId: 'all' }
    await form.reconnect()
    expect(form.shown()).toEqual(kept)
    await form.retry()
    expect(form.shown()).toEqual(kept)
    const status = form.holdStatus()
    await form.reconnect()
    await form.cancel()
    await settle(status.release)
    expect(form.shown()).toEqual({ draft: CLOSED, site: 'all' })
  })

  it('but never into another paired computer', async () => {
    const form = await openFormFromRefusedA()
    await form.switchComputer()
    await form.open()
    expect(form.shown().draft).toEqual(['', '', ''])
  })

  it('when a sign-in is refused after that login started working elsewhere', async () => {
    const form = await openFormFromRefusedA()
    const answer = Promise.withResolvers<unknown>()
    form.desktop.connect = () => answer.promise
    await form.submit()
    form.desktop.jira.sites = [REFUSED_A, B, C]
    await form.retry()
    await settle(() => answer.resolve({ ok: false, error: 'Invalid credentials' }))
    expect(form.shown()).toEqual({ draft: C_DRAFT, site: 'a' })
    await form.reconnect()
    expect(form.shown()).toEqual({ draft: C_DRAFT, site: 'a' })
  })

  it.each([
    { name: 'the login already worked', draft: B_DRAFT, email: undefined },
    { name: 'the text was edited since', draft: C_DRAFT, email: 'other@acme.com' }
  ])('when an answer is lost but $name', async ({ draft, email }) => {
    const form = await openFormFromRefusedA(draft)
    form.desktop.connect = loseAnswer
    await form.submit()
    const typed = draft.with(1, email ?? draft[1]!)
    fillDraft(tree!, email ? typed : [])
    form.desktop.jira.sites = [REFUSED_A, B, C]
    await form.reconnect()
    expect(form.shown()).toEqual({ draft: typed, site: 'a' })
  })
})

describe('a saved or lost sign-in proves nothing more than the phone read', () => {
  it('when Jira could not be read before it was sent', async () => {
    const form = await openFormFromRefusedA(B_DRAFT)
    form.desktop.offline = true
    await form.retry()
    form.desktop.connect = loseAnswer
    await form.submit()
    form.desktop.offline = false
    await form.reconnect()
    expect(form.shown()).toEqual({ draft: B_DRAFT, site: 'a' })
  })

  it.each(['before', 'after'])(
    'when it was sent ahead of the first status, from a form opened %s the reconnect',
    async (opened) => {
      const form = await openFormFromRefusedA(A_DRAFT)
      if (opened === 'after') {
        await form.cancel()
      }
      form.desktop.jira.sites = [site('a'), B]
      const status = form.holdStatus()
      await form.reconnect()
      if (opened === 'after') {
        form.pick('a')
        await form.open()
        fillDraft(tree!, A_DRAFT)
      }
      form.desktop.connect = loseAnswer
      await form.submit()
      await settle(status.release)
      expect(form.shown()).toEqual({ draft: A_DRAFT, site: 'a' })
    }
  )

  it('when its site was refused only after the last full status', async () => {
    const form = await openFormFromRefusedA()
    form.desktop.connect = () => {
      form.desktop.jira = { sites: [REFUSED_A, site('b', true), C], selectedSiteId: 'c' }
      return { ok: true }
    }
    await form.submit()
    form.pick('b')
    await form.open()
    fillDraft(tree!, B_DRAFT)
    form.desktop.connect = loseAnswer
    await form.submit()
    const status = form.holdStatus()
    await form.reconnect()
    expect(form.shown().draft).toEqual(B_DRAFT)
    await settle(status.release)
    expect(form.shown()).toEqual({ draft: B_DRAFT, site: 'b' })
  })
})

describe('Connect Jira closes on the site just signed in', () => {
  it.each(['before', 'after'])('when a status read %s the lost answer shows it', async (order) => {
    const form = await openFormFromRefusedA()
    const answer = Promise.withResolvers<unknown>()
    form.desktop.connect = () => answer.promise.then(loseAnswer)
    await form.submit()
    form.desktop.jira = { sites: [REFUSED_A, B, C], selectedSiteId: 'a' }
    if (order === 'before') {
      await form.retry()
      expect(form.shown().draft).toEqual(C_DRAFT)
    }
    await settle(() => answer.resolve(null))
    if (order === 'after') {
      await form.reconnect()
    }
    expect(form.shown()).toEqual({ draft: CLOSED, site: 'c' })
  })

  it('but not from a kept status older than the refusal the phone last saw', async () => {
    const form = await openFormFromRefusedA()
    await form.cancel()
    form.desktop.jira.sites = [site('a'), B]
    await form.retry()
    form.desktop.jira.sites = [REFUSED_A, B]
    await form.check()
    form.pick('a')
    await form.open()
    fillDraft(tree!, A_DRAFT)
    form.desktop.connect = loseAnswer
    await form.submit()
    const status = form.holdStatus()
    await form.reconnect()
    expect(form.shown().draft).toEqual(A_DRAFT)
    await settle(status.release)
    expect(form.shown()).toEqual({ draft: A_DRAFT, site: 'a' })
    form.desktop.jira.sites = [site('a'), B]
    await form.reconnect()
    expect(form.shown()).toEqual({ draft: CLOSED, site: 'a' })
  })

  it('when the opening site works again too', async () => {
    const form = await openFormFromRefusedA()
    form.desktop.jira.sites = [site('a'), B]
    await form.reconnect()
    form.desktop.connect = () => {
      form.desktop.jira = { sites: [site('a'), B, C], selectedSiteId: 'c' }
      return { ok: true }
    }
    await form.submit()
    expect(form.shown()).toEqual({ draft: CLOSED, site: 'c' })
  })

  it('when the connection was replaced before the save finished', async () => {
    const form = await openFormFromRefusedA(B_DRAFT)
    const status = Promise.withResolvers<unknown>()
    form.desktop.connect = () => {
      form.desktop.jira.held = status.promise
      return { ok: true }
    }
    await form.submit()
    form.desktop.jira = { sites: [REFUSED_A, B], selectedSiteId: 'b' }
    await form.replaceConnection()
    await settle(() => status.resolve(null))
    expect(form.shown()).toEqual({ draft: CLOSED, site: 'b' })
  })

  it('and a later check leaves a newer pick alone', async () => {
    const form = await openFormFromRefusedA()
    form.desktop.connect = () => {
      form.desktop.offline = true
      return { ok: true }
    }
    await form.submit()
    form.desktop.offline = false
    form.desktop.jira = { sites: [REFUSED_A, B, C], selectedSiteId: 'c' }
    form.pick('b')
    await settle(() => savedNotice()?.onConfirm())
    expect(savedNotice()).toBeUndefined()
    expect(form.shown()).toEqual({ draft: CLOSED, site: 'b' })
  })
})

describe('a sign-in the computer finishes after the phone lost its answer', () => {
  it.each(['path move', 'drop'] as const)('closes the form once saved, after a %s', async (how) => {
    const form = await loseRunningSignIn(how)
    await form.save()
    expect(form.shown()).toEqual({ draft: CLOSED, site: 'c' })
    expect(savedNotice()).toBeUndefined()
  })

  it.each(['path move', 'drop'] as const)('shows why it was refused, after a %s', async (how) => {
    const form = await loseRunningSignIn(how)
    await form.refuse('Jira rejected the credential.')
    expect(form.shown()).toEqual({ draft: C_DRAFT, site: 'a' })
    expect(errorLine()).toBe('Jira rejected the credential.')
  })

  it('offers the usual check when it was saved but Jira could not be read', async () => {
    const form = await loseRunningSignIn('path move')
    form.desktop.offline = true
    await form.save()
    expect(savedNotice()?.message).toBe("Couldn't refresh Jira yet.")
    form.desktop.offline = false
    await settle(() => savedNotice()?.onConfirm())
    expect(savedNotice()).toBeUndefined()
    expect(form.shown()).toEqual({ draft: CLOSED, site: 'c' })
  })

  it('ignores a late success after an edit', async () => {
    const form = await loseRunningSignIn('path move')
    expect(form.desktop.asks).toBe(1)
    const typed = C_DRAFT.with(1, 'other@acme.com')
    fillDraft(tree!, typed)
    await form.save()
    expect(form.shown()).toEqual({ draft: typed, site: 'a' })
  })

  it('changes nothing when the computer does not know it', async () => {
    const form = await openFormFromRefusedA()
    form.desktop.connect = loseToPathMove
    await form.submit()
    expect(form.desktop.asks).toBe(1)
    expect(form.shown()).toEqual({ draft: C_DRAFT, site: 'a' })
    expect(errorLine()).toBe("Couldn't reach your computer. Try again.")
  })

  it('is the only one asked about', async () => {
    const form = await openFormFromRefusedA()
    const answer = Promise.withResolvers<unknown>()
    form.desktop.connect = () => answer.promise
    await form.reconnect()
    await form.submit()
    expect(form.desktop.asks).toBeUndefined()
    await settle(() => answer.resolve({ ok: true }))
    await form.reconnect()
    expect(form.desktop.asks).toBeUndefined()
  })
})
