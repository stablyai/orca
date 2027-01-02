import { createElement, type ReactNode } from 'react'
import { Text } from 'react-native'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { LoadingSpinner } from '../../../components/feedback/LoadingSpinner'
import type { MobileSessionActiveContentController } from '../../mobile-session-active-content-controller'
import {
  MobileNativeChatInstallHero,
  MobileNativeChatInstallStrip
} from './MobileNativeChatInstall'
import { mobileManagedInstallCard, mobileTerminalInstallCard } from './mobile-agent-install-card'
import { useMobileAgentInstall, type MobileAgentInstall } from './use-mobile-agent-install'

type TestState = {
  active: boolean
  routeShown: boolean
  phase?: string
  program: 'missing' | 'available' | 'installable'
  managedRuntime: boolean
  installerProgress: 'running' | 'ended' | 'agentInFront'
}
const state: TestState = {
  active: true,
  routeShown: true,
  program: 'missing',
  managedRuntime: false,
  installerProgress: 'running'
}
const inspectRequest = vi.fn(async () => ({}))
const refreshRequest = vi.fn(async () => ({}))
const managedSubscribe = vi.fn((_client: unknown, _agent: string, _shown: boolean) => null)
const availabilityListeners = new Set<() => void>()
const makeSnapshot = (chatProgram: TestState['program'], revision?: number) => ({
  state: 'received' as const,
  byAgent: new Map([['gemini', { chatProgram }]]),
  ...(revision !== undefined ? { revision } : {})
})
let createdTerminal: string | null | undefined
let snapshot = makeSnapshot('missing')

vi.mock('react-native', () => ({
  ActivityIndicator: 'A',
  Platform: { OS: 'ios', select: (m: Record<string, unknown>) => m.ios ?? m.default },
  Pressable: 'P',
  StyleSheet: { create: <T>(s: T): T => s, hairlineWidth: 1, flatten: (s: unknown) => s },
  Text: 'Text',
  View: 'V'
}))
vi.mock('lucide-react-native', () => ({
  CircleAlert: 'C',
  Download: 'D',
  ExternalLink: 'E',
  SearchX: 'S',
  TriangleAlert: 'T'
}))
vi.mock('../../../components/controls/MobilePendingButton', () => ({ MobilePendingButton: 'B' }))
vi.mock('../../../components/feedback/LoadingSpinner', () => ({ LoadingSpinner: 'LoadingSpinner' }))
vi.mock('../../../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: 'MobileAgentIcon' }))
vi.mock('../../../components/motion/css-transition', () => ({
  cssTransition: () => null,
  MotionView: ({ children, ...p }: { children?: ReactNode }) => createElement('M', p, children)
}))
vi.mock('../../../components/motion/use-fade-presence', () => ({
  useFadePresence: () => ({ mounted: false, motion: { ref: null, style: null } })
}))
vi.mock('../../../platform/accessibility/use-reduced-motion', () => ({ useReduceMotion: () => 0 }))
vi.mock('../../../components/feedback/use-spinner-wait', () => ({ useSpinnerWait: () => ({}) }))
vi.mock('../../../hooks/use-now', () => ({ useAppActive: () => state.active }))
vi.mock('../../../navigation/route-shown', () => ({ useRouteShown: () => state.routeShown }))
vi.mock('../../../platform/haptics/haptics', () => ({ triggerError: vi.fn() }))
vi.mock('../../../platform/external-links/external-link', () => ({ openExternalLink: vi.fn() }))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_: string, f: string) => f
}))
vi.mock('../../../components/host-connection/host-protocol-gates-context', () => ({
  useOptionalHostProtocolGates: () => ({ hostPlatform: 'darwin' })
}))
vi.mock('../../../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: () => true
}))
vi.mock('../agent-session/use-mobile-structured-session-host-execution', () => ({
  useMobileStructuredSessionHostExecutionPhase: () => state.phase
}))
vi.mock('../agent-session/mobile-structured-agent-availability-feed', () => ({
  useMobileStructuredAgentAvailability: () => makeSnapshot(state.program),
  mobileStructuredAgentAvailabilityFeed: () => ({
    getSnapshot: () => snapshot,
    subscribe: (fn: () => void) => (
      availabilityListeners.add(fn),
      () => availabilityListeners.delete(fn)
    )
  })
}))
vi.mock('../agent-session/use-mobile-registered-agent', () => ({
  useMobileRegisteredAgent: () => ({ managedRuntime: state.managedRuntime })
}))
vi.mock('./use-mobile-managed-install', () => ({
  useMobileManagedInstall: (client: unknown, agent: string, shown: boolean) =>
    managedSubscribe(client, agent, shown)
}))
vi.mock('../native-chat-terminal-runner', () => ({
  nativeChatTerminalRunner: () => (_: string, done: (id: string, term?: string | null) => void) =>
    done('tab-1', createdTerminal)
}))
vi.mock('../../../terminal/host-operations/mobile-terminal-operations', () => ({
  terminalProcessInspect: { request: () => inspectRequest(), interpret: () => ({}) }
}))
vi.mock('../../agent-launch/mobile-agent-detection-operations', () => ({
  preflightRefreshAgentsRead: { request: () => refreshRequest(), interpret: () => {} }
}))
vi.mock('#shared/terminal/pty/lifecycle/agent-installer-progress', () => ({
  agentInstallerProgress: () => state.installerProgress
}))

const defaultTab = { id: 'tab-1', type: 'terminal', terminal: 'term-1' } as const
type TabState = {
  sessionTabs: (typeof defaultTab)[]
  appliedSessionTabsRevisionRef?: { current: number }
}
const tabState: TabState = { sessionTabs: [defaultTab] }
const tabReconciliation: { fetchSessionTabs?: () => Promise<void> } = {}
const chatCtl = { showNativeChat: true, nativeChatStructured: true, nativeChatAgent: 'gemini' }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test controller supplies only fields read by useMobileAgentInstall.
const controller = {
  connection: { client: {} },
  route: { worktreeId: 'w-1' },
  selection: {},
  nativeChat: { nativeChatController: chatCtl },
  tabState,
  tabReconciliation
} as unknown as MobileSessionActiveContentController

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((fn) => fn())
  vi.useRealTimers()
  Object.assign(state, {
    active: true,
    routeShown: true,
    phase: undefined,
    program: 'missing',
    managedRuntime: false,
    installerProgress: 'running'
  })
  createdTerminal =
    tabState.appliedSessionTabsRevisionRef =
    tabReconciliation.fetchSessionTabs =
      undefined
  chatCtl.showNativeChat = true
  tabState.sessionTabs = [defaultTab]
  inspectRequest.mockReset().mockResolvedValue({})
  refreshRequest.mockReset().mockResolvedValue({})
  managedSubscribe.mockReset().mockReturnValue(null)
  availabilityListeners.clear()
})

type Latest = { card: MobileAgentInstall | null }
type Rerender = () => Promise<void>
const emit = () => availabilityListeners.forEach((fn) => fn())
const pub = (p: TestState['program'] = 'missing', rev?: number) => (
  (snapshot = makeSnapshot(p, rev)),
  act(async () => emit())
)
const publish = async (r: Rerender, p: TestState['program'] = 'missing', rev?: number) => (
  await pub(p, rev),
  await r()
)
const adv = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const start = (l: Latest) => act(() => l.card!.act())
const startTick = async (l: Latest, ms = 3_000) => (await start(l), await adv(ms))
const deferred = () => {
  let resolve!: (v: Record<string, unknown>) => void
  return { promise: new Promise<Record<string, unknown>>((n) => (resolve = n)), resolve }
}
const revReply = (rev: number) => ({ ok: true, result: { agents: [], availabilityRevision: rev } })
const mount = async (program: TestState['program'] = state.program, revision?: number) => {
  vi.useFakeTimers()
  state.program = program
  snapshot = makeSnapshot(program, revision)
  const latest: Latest = { card: null }
  const View = (): null => ((latest.card = useMobileAgentInstall(controller)), null)
  let tr: ReactTestRenderer | undefined
  const rerender = () =>
    act(async () => void (tr ? tr.update(createElement(View)) : (tr = create(createElement(View)))))
  await rerender()
  const unmount = () => act(() => void tr?.unmount())
  cleanups.push(unmount)
  return { latest, rerender, unmount }
}
const mountReady = async (rev?: number) => {
  const view = await mount('missing', rev)
  return (await pub('missing', rev), view)
}
const settled = () => expect([availabilityListeners.size, vi.getTimerCount()]).toEqual([0, 0])
const working = (l: Latest) =>
  expect([l.card?.card.failed, l.card?.card.working]).toEqual([false, true])
const failed = (l: Latest, retry?: boolean) => {
  expect(l.card?.card.failed).toBe(true)
  if (retry) {
    expect(l.card?.card.action?.label).toBe('Try again')
  }
  settled()
}
const calls = (i: number, r: number, t?: number) =>
  expect(
    t === undefined
      ? [inspectRequest.mock.calls.length, refreshRequest.mock.calls.length]
      : [inspectRequest.mock.calls.length, refreshRequest.mock.calls.length, vi.getTimerCount()]
  ).toEqual(t === undefined ? [i, r] : [i, r, t])
const tick = async (ms: number, i: number, r: number) => (await adv(ms), calls(i, r))
const setRoute = (shown: boolean, r: Rerender) => ((state.routeShown = shown), r())
const setChat = (shown: boolean, r: Rerender) => ((chatCtl.showNativeChat = shown), r())
const failAt = async (l: Latest, r: Rerender, rev?: number, retry?: boolean) => (
  await publish(r, 'missing', rev),
  failed(l, retry)
)
const workAt = async (l: Latest, r: Rerender) => (await r(), working(l))
const clearAvailable = async (l: Latest, r: Rerender, rev?: number) => {
  state.program = 'available'
  await publish(r, 'available', rev)
  await r()
  expect([l.card, availabilityListeners.size]).toEqual([null, 0])
}
const reopenMissing = async (r: Rerender, rev?: number) => {
  state.program = 'missing'
  await r()
  await pub('missing', rev)
}
const setPhase = async (p: string | undefined, r: Rerender) => ((state.phase = p), await r())
const tickWork = async (ms: number, i: number, rf: number, l: Latest) => {
  await tick(ms, i, rf)
  working(l)
}
const resolveP = (p: ReturnType<typeof deferred>, v: Record<string, unknown> = {}) =>
  act(async () => p.resolve(v))
const untaggedTimeout = async (l: Latest, r: Rerender) => {
  const p = deferred()
  refreshRequest.mockImplementationOnce(() => p.promise)
  await startTick(l)
  snapshot = makeSnapshot('missing')
  await act(async () => (emit(), p.resolve({ ok: true, result: { agents: [] } })))
  await adv(10_000)
  await workAt(l, r)
}

it('stops polling when switching to a ready chat and pauses while the route is covered', async () => {
  const { latest, rerender } = await mountReady()
  expect(latest.card?.card.working).toBe(false)
  await start(latest)
  working(latest)
  expect(vi.getTimerCount()).toBe(1)
  await tick(3_000, 1, 1)
  await setPhase('ready', rerender)
  expect([latest.card, vi.getTimerCount()]).toEqual([null, 0])
  await tick(30_000, 1, 1)
  await setPhase(undefined, rerender)
  working(latest)
  calls(2, 1, 1)
  await setRoute(false, rerender)
  expect(vi.getTimerCount()).toBe(0)
  await tick(30_000, 2, 1)
  await setRoute(true, rerender)
  calls(3, 1, 1)
  await clearAvailable(latest, rerender)
  expect(vi.getTimerCount()).toBe(0)
})

it('correlates pre-reply frames by revision, rejects unrelated/stale frames, and handles timeouts/failures', async () => {
  let rev = 1
  refreshRequest.mockImplementation(
    async () => ((snapshot = makeSnapshot('missing', ++rev)), emit(), revReply(rev))
  )
  const v0 = await mount('missing', rev)
  expect(refreshRequest).toHaveBeenCalledTimes(1)
  settled()
  state.installerProgress = 'ended'
  await startTick(v0.latest)
  failed(v0.latest)
  refreshRequest.mockRejectedValueOnce(new Error('offline'))
  state.active = false
  v0.unmount()
  state.active = true
  ;(await mount()).unmount()
  settled()
  refreshRequest.mockReset().mockResolvedValueOnce(revReply(1))
  const v1 = await mountReady(1)
  const pending = deferred()
  refreshRequest.mockImplementationOnce(() => pending.promise)
  await startTick(v1.latest)
  expect(refreshRequest).toHaveBeenCalledTimes(2)
  snapshot = makeSnapshot('missing', 2)
  await act(async () => (emit(), pending.resolve(revReply(3))))
  await workAt(v1.latest, v1.rerender)
  await clearAvailable(v1.latest, v1.rerender, 3)
  v1.unmount()
  refreshRequest.mockReset().mockResolvedValue({})
  const v2 = await mountReady()
  await untaggedTimeout(v2.latest, v2.rerender)
  await clearAvailable(v2.latest, v2.rerender)
  await reopenMissing(v2.rerender)
  await untaggedTimeout(v2.latest, v2.rerender)
  await adv(3_000)
  await failAt(v2.latest, v2.rerender)
  v2.unmount()
  const v3 = await mountReady(100)
  refreshRequest.mockResolvedValueOnce(revReply(2))
  await startTick(v3.latest)
  await workAt(v3.latest, v3.rerender)
  expect(availabilityListeners.size).toBe(1)
  await publish(v3.rerender, 'missing', 1)
  working(v3.latest)
  await clearAvailable(v3.latest, v3.rerender, 2)
})

it('skips follow-up refreshes while covered and rechecks once on delayed missing discovery', async () => {
  const v0 = await mount('available')
  expect(v0.latest.card).toBeNull()
  calls(0, 0)
  state.program = 'missing'
  await v0.rerender()
  expect(v0.latest.card).not.toBeNull()
  await publish(v0.rerender)
  await publish(v0.rerender)
  calls(0, 1)
  v0.unmount()
  const { latest, rerender } = await mountReady()
  let pending = deferred()
  inspectRequest.mockImplementation(() => (pending = deferred()).promise)
  state.installerProgress = 'ended'
  await startTick(latest)
  calls(1, 2)
  const finishCovered = async (refreshes: number) => (
    await setRoute(false, rerender),
    await resolveP(pending),
    expect(refreshRequest).toHaveBeenCalledTimes(refreshes)
  )
  await finishCovered(2)
  await setRoute(true, rerender)
  await resolveP(pending)
  calls(2, 3)
  await pub()
  state.installerProgress = 'agentInFront'
  await startTick(latest, 15_000)
  expect(inspectRequest).toHaveBeenCalledTimes(3)
  await finishCovered(3)
})

it('tracks unlisted tabs, offers Retry on hidden close, and revalidates reappearing tabs', async () => {
  tabState.sessionTabs = []
  const { latest, rerender } = await mountReady(1)
  await startTick(latest)
  await workAt(latest, rerender)
  calls(0, 1)
  await setRoute(false, rerender)
  expect(vi.getTimerCount()).toBe(0)
  await tick(30_000, 0, 1)
  await setRoute(true, rerender)
  tabState.sessionTabs = [defaultTab]
  await tickWork(3_000, 1, 1, latest)
  const pendingRefresh = deferred()
  refreshRequest.mockImplementationOnce(() => pendingRefresh.promise)
  await setChat(false, rerender)
  await adv(6_000)
  tabState.sessionTabs = []
  await setChat(true, rerender)
  calls(1, 2)
  tabState.sessionTabs = [defaultTab]
  await rerender()
  await resolveP(pendingRefresh, revReply(2))
  await publish(rerender, 'missing', 2)
  working(latest)
  refreshRequest.mockResolvedValueOnce(revReply(3))
  tabState.sessionTabs = []
  await tick(3_000, 1, 3)
  await failAt(latest, rerender, 3, true)
  await tick(30_000, 1, 3)
})

it('waits for authoritative tab reconciliation or terminal_gone instead of failing an unlisted live install', async () => {
  tabState.sessionTabs = []
  tabState.appliedSessionTabsRevisionRef = { current: 1 }
  let pendingFetch = deferred()
  const fetchTabs = vi.fn(() => pendingFetch.promise.then(() => {}))
  tabReconciliation.fetchSessionTabs = fetchTabs
  const { latest, rerender } = await mountReady(1)
  await start(latest)
  await tickWork(12_000, 0, 1, latest)
  expect(fetchTabs).toHaveBeenCalledTimes(1)
  await resolveP(pendingFetch)
  pendingFetch = deferred()
  await tick(3_000, 0, 1)
  expect(fetchTabs).toHaveBeenCalledTimes(2)
  tabState.sessionTabs = [defaultTab]
  tabState.appliedSessionTabsRevisionRef.current = 2
  await resolveP(pendingFetch)
  await rerender()
  await tickWork(3_000, 1, 1, latest)
  tabState.sessionTabs = []
  await clearAvailable(latest, rerender, 2)
  await reopenMissing(rerender, 2)
  fetchTabs.mockImplementationOnce(
    async () => void (tabState.appliedSessionTabsRevisionRef!.current = 3)
  )
  refreshRequest.mockResolvedValueOnce(revReply(3))
  await startTick(latest)
  await tick(3_000, 1, 3)
  await failAt(latest, rerender, 3)
  createdTerminal = 'term-1'
  inspectRequest.mockResolvedValueOnce({ ok: false, error: { code: 'terminal_gone' } })
  refreshRequest.mockResolvedValueOnce(revReply(4))
  await startTick(latest)
  await failAt(latest, rerender, 4)
  calls(2, 4)
})

it('announces hero status changes in a polite live region without wrapping actions', () => {
  const card = mobileTerminalInstallCard('Gemini', 'running', true, (_k, f) => f)
  const install: MobileAgentInstall = { agent: 'gemini', card, busy: false, act: vi.fn() }
  let tr: ReactTestRenderer | undefined
  act(() => void (tr = create(createElement(MobileNativeChatInstallHero, { install }))))
  const regions = tr!.root.findAll(
    (n) => n.props.accessibilityLiveRegion === 'polite' && n.props['aria-live'] === 'polite'
  )
  const spinners = (node: (typeof regions)[number]) => node.findAllByType(LoadingSpinner).length
  expect(regions).toHaveLength(1)
  expect(regions[0]!.findAllByType(Text).map((n) => n.props.children)).toContain(card.title)
  expect([spinners(regions[0]!), spinners(tr!.root)]).toEqual([0, 1])
  act(() => tr?.unmount())

  // Download progress stays outside the polite live region in both hero and strip.
  const t = (_key: string, fallback: string) => fallback
  const downloadingCard = mobileManagedInstallCard(
    'Codex',
    {
      available: true,
      source: null,
      operation: {
        id: 'op-1',
        kind: 'install',
        phase: 'downloading',
        downloadedBytes: 2_500_000,
        totalBytes: 10_000_000
      }
    },
    t
  )!
  const managedInstall: MobileAgentInstall = {
    agent: 'codex',
    card: downloadingCard,
    busy: false,
    act: vi.fn()
  }
  for (const element of [
    createElement(MobileNativeChatInstallHero, { install: managedInstall }),
    createElement(MobileNativeChatInstallStrip, { install: managedInstall, emptyChat: false })
  ]) {
    let view: ReactTestRenderer | undefined
    act(() => {
      view = create(element)
    })
    const liveRegions = view!.root.findAll(
      (node) =>
        node.props.accessibilityLiveRegion === 'polite' && node.props['aria-live'] === 'polite'
    )
    expect(liveRegions).toHaveLength(1)
    const liveTexts = liveRegions[0]!.findAllByType(Text).map((node) => node.props.children)
    expect(liveTexts).toContain(downloadingCard.title)
    expect(liveTexts).not.toContain('25%')
    act(() => view?.unmount())
  }
})

it('gates managed install subscription admission on route and foreground visibility', async () => {
  state.program = 'installable'
  state.managedRuntime = true
  const { rerender, unmount } = await mount()
  expect(managedSubscribe).toHaveBeenLastCalledWith(expect.anything(), 'gemini', true)

  state.routeShown = false
  await rerender()
  expect(managedSubscribe).toHaveBeenLastCalledWith(expect.anything(), 'gemini', false)

  state.routeShown = true
  state.active = false
  await rerender()
  expect(managedSubscribe).toHaveBeenLastCalledWith(expect.anything(), 'gemini', false)

  state.active = true
  await rerender()
  expect(managedSubscribe).toHaveBeenLastCalledWith(expect.anything(), 'gemini', true)

  unmount()
})
