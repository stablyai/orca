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
  phase: string | undefined
  program: 'missing' | 'available' | 'installable'
  managedRuntime: boolean
  installerProgress: 'running' | 'ended' | 'agentInFront'
}
const defaultState = (): TestState => ({
  active: true,
  routeShown: true,
  phase: undefined,
  program: 'missing',
  managedRuntime: false,
  installerProgress: 'running'
})
const state: TestState = defaultState()
const inspectRequest = vi.fn(async () => ({}))
const refreshRequest = vi.fn(async () => ({}))
const managedSubscribe = vi.fn((_client: unknown, _agent: string, _shown: boolean) => null)
const availabilityListeners = new Set<() => void>()
const makeSnapshot = (chatProgram: TestState['program'], revision?: number) => ({
  state: 'received' as const,
  byAgent: new Map([['gemini', { chatProgram }]]),
  ...(revision !== undefined ? { revision } : {})
})
let snapshot: ReturnType<typeof makeSnapshot> = makeSnapshot('missing')

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios ?? map.default },
  Pressable: 'Pressable',
  StyleSheet: { create: <T>(styles: T): T => styles, hairlineWidth: 1, flatten: (s: unknown) => s },
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({
  CircleAlert: 'CircleAlert',
  Download: 'Download',
  ExternalLink: 'ExternalLink',
  SearchX: 'SearchX',
  TriangleAlert: 'TriangleAlert'
}))
vi.mock('../../../components/controls/MobilePendingButton', () => ({
  MobilePendingButton: 'MobilePendingButton'
}))
vi.mock('../../../components/feedback/LoadingSpinner', () => ({ LoadingSpinner: 'LoadingSpinner' }))
vi.mock('../../../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: 'MobileAgentIcon' }))
vi.mock('../../../components/motion/css-transition', () => ({
  cssTransition: () => null,
  MotionView: ({ children, ...props }: { children?: ReactNode }) =>
    createElement('MotionView', props, children)
}))
vi.mock('../../../components/motion/use-fade-presence', () => ({
  useFadePresence: () => ({ mounted: false, motion: { ref: null, style: null } })
}))
vi.mock('../../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => false
}))
vi.mock('../../../components/feedback/use-spinner-wait', () => ({
  useSpinnerWait: () => ({ ref: null, style: null })
}))
vi.mock('../../../hooks/use-now', () => ({ useAppActive: () => state.active }))
vi.mock('../../../navigation/route-shown', () => ({ useRouteShown: () => state.routeShown }))
vi.mock('../../../platform/haptics/haptics', () => ({ triggerError: vi.fn() }))
vi.mock('../../../platform/external-links/external-link', () => ({ openExternalLink: vi.fn() }))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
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
    subscribe: (listener: () => void) => {
      availabilityListeners.add(listener)
      return () => availabilityListeners.delete(listener)
    }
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
  nativeChatTerminalRunner: () => (_command: string, onCreated: (tabId: string) => void) =>
    onCreated('tab-1')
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
const tabState: { sessionTabs: (typeof defaultTab)[] } = { sessionTabs: [defaultTab] }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test controller supplies only fields read by useMobileAgentInstall.
const controller = {
  connection: { client: {} },
  route: { worktreeId: 'w-1' },
  selection: {},
  nativeChat: {
    nativeChatController: {
      showNativeChat: true,
      nativeChatStructured: true,
      nativeChatAgent: 'gemini'
    }
  },
  tabState
} as unknown as MobileSessionActiveContentController

const cleanups: (() => void)[] = []

afterEach(() => {
  cleanups.splice(0).forEach((fn) => fn())
  vi.useRealTimers()
  Object.assign(state, defaultState())
  controller.nativeChat.nativeChatController.showNativeChat = true
  tabState.sessionTabs = [defaultTab]
  inspectRequest.mockReset().mockResolvedValue({})
  refreshRequest.mockReset().mockResolvedValue({})
  managedSubscribe.mockReset().mockReturnValue(null)
  availabilityListeners.clear()
})

const mountInstall = async (program: TestState['program'] = state.program, revision?: number) => {
  vi.useFakeTimers()
  state.program = program
  snapshot = makeSnapshot(program, revision)
  const latest: { card: MobileAgentInstall | null } = { card: null }
  const View = (): null => ((latest.card = useMobileAgentInstall(controller)), null)
  let renderer: ReactTestRenderer | undefined
  const rerender = () =>
    act(
      async () =>
        void (renderer
          ? renderer.update(createElement(View))
          : (renderer = create(createElement(View))))
    )
  await rerender()
  const unmount = () => act(() => void renderer?.unmount())
  cleanups.push(unmount)
  return { latest, rerender, unmount }
}

type Latest = { card: MobileAgentInstall | null }
type Rerender = () => Promise<void>
const publishFrame = (chatProgram: 'missing' | 'available' = 'missing', revision?: number) => (
  (snapshot = makeSnapshot(chatProgram, revision)),
  act(async () => availabilityListeners.forEach((listener) => listener()))
)
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const startInstall = (latest: Latest) => act(() => latest.card!.act())
const deferredRecord = () => {
  let resolve!: (value: Record<string, unknown>) => void
  return { promise: new Promise<Record<string, unknown>>((next) => (resolve = next)), resolve }
}
const revReply = (rev: number) => ({ ok: true, result: { agents: [], availabilityRevision: rev } })
const mountReady = async (rev?: number) => {
  const view = await mountInstall('missing', rev)
  return (await publishFrame('missing', rev), view)
}
const startAndTick = async (latest: Latest, ms = 3_000) => (
  await startInstall(latest),
  await advance(ms)
)
const expectSettled = () => (
  expect(availabilityListeners.size).toBe(0),
  expect(vi.getTimerCount()).toBe(0)
)
const setRoute = (shown: boolean, rerender: Rerender) => ((state.routeShown = shown), rerender())
const setChat = (shown: boolean, rerender: Rerender) => (
  (controller.nativeChat.nativeChatController.showNativeChat = shown),
  rerender()
)
const publish = async (r: Rerender, program: 'missing' | 'available' = 'missing', rev?: number) => (
  await publishFrame(program, rev),
  await r()
)
const expectWorking = (latest: Latest) => (
  expect(latest.card?.card.failed).toBe(false),
  expect(latest.card?.card.working).toBe(true)
)
const expectCalls = (inspects: number, refreshes: number) => (
  expect(inspectRequest).toHaveBeenCalledTimes(inspects),
  expect(refreshRequest).toHaveBeenCalledTimes(refreshes)
)
const clearAvailable = async (latest: Latest, rerender: Rerender, revision?: number) => (
  (state.program = 'available'),
  await publish(rerender, 'available', revision),
  await rerender(),
  expect(latest.card).toBeNull(),
  expect(availabilityListeners.size).toBe(0)
)
const untaggedPreReplyTimeout = async (latest: Latest, rerender: Rerender) => {
  const pending = deferredRecord()
  refreshRequest.mockImplementationOnce(() => pending.promise)
  await startAndTick(latest)
  snapshot = makeSnapshot('missing')
  await act(async () => {
    availabilityListeners.forEach((listener) => listener())
    pending.resolve({ ok: true, result: { agents: [] } })
  })
  await advance(10_000)
  await rerender()
  expectWorking(latest)
}
const tickAndCheck = async (ms: number, inspects: number, refreshes: number) => (
  await advance(ms),
  expectCalls(inspects, refreshes)
)

it('stops polling when switching to a ready chat and pauses while the route is covered', async () => {
  const { latest, rerender } = await mountReady()
  expect(latest.card?.card.working).toBe(false)
  await startInstall(latest)
  expectWorking(latest)
  expect(vi.getTimerCount()).toBe(1)
  await tickAndCheck(3_000, 1, 1)
  state.phase = 'ready'
  await rerender()
  expect(latest.card).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  await tickAndCheck(30_000, 1, 1)
  state.phase = undefined
  await rerender()
  expectWorking(latest)
  expectCalls(2, 1)
  expect(vi.getTimerCount()).toBe(1)
  await setRoute(false, rerender)
  expect(vi.getTimerCount()).toBe(0)
  await tickAndCheck(30_000, 2, 1)
  await setRoute(true, rerender)
  expectCalls(3, 1)
  expect(vi.getTimerCount()).toBe(1)
  await clearAvailable(latest, rerender)
  expect(vi.getTimerCount()).toBe(0)
})

it('correlates a pre-reply availability frame by revision and releases on RPC failure', async () => {
  let rev = 1
  refreshRequest.mockImplementation(async () => {
    snapshot = makeSnapshot('missing', ++rev)
    availabilityListeners.forEach((listener) => listener())
    return revReply(rev)
  })
  const { latest, unmount } = await mountInstall('missing', rev)
  expect(refreshRequest).toHaveBeenCalledTimes(1)
  expectSettled()
  state.installerProgress = 'ended'
  await startAndTick(latest)
  expect(latest.card?.card.failed).toBe(true)
  expectSettled()
  refreshRequest.mockRejectedValueOnce(new Error('offline'))
  state.active = false
  unmount()
  state.active = true
  await mountInstall()
  expectSettled()
})

it('does not mark an ended install failed from an unrelated pre-reply missing publication', async () => {
  refreshRequest.mockResolvedValueOnce(revReply(1))
  const { latest, rerender } = await mountReady(1)
  expect(refreshRequest).toHaveBeenCalledTimes(1)
  const pending = deferredRecord()
  refreshRequest.mockImplementationOnce(() => pending.promise)
  state.installerProgress = 'ended'
  await startAndTick(latest)
  expect(refreshRequest).toHaveBeenCalledTimes(2)
  snapshot = makeSnapshot('missing', 2)
  await act(async () => {
    availabilityListeners.forEach((listener) => listener())
    pending.resolve(revReply(3))
  })
  await rerender()
  expectWorking(latest)
  await clearAvailable(latest, rerender, 3)
})

it('keeps legacy untagged hosts working past an unrelated pre-reply timeout and rechecks on the next tick', async () => {
  const { latest, rerender } = await mountReady()
  state.installerProgress = 'ended'
  await untaggedPreReplyTimeout(latest, rerender)
  await clearAvailable(latest, rerender)
  state.program = 'missing'
  await rerender()
  await publishFrame()
  await untaggedPreReplyTimeout(latest, rerender)
  await advance(3_000)
  await publish(rerender, 'missing')
  expect(latest.card?.card.failed).toBe(true)
  expect(availabilityListeners.size).toBe(0)
})

it('skips follow-up refresh RPCs when the route is covered while awaiting inspection and re-enters on return', async () => {
  const { latest, rerender } = await mountReady()
  let pending = deferredRecord()
  inspectRequest.mockImplementation(() => (pending = deferredRecord()).promise)
  state.installerProgress = 'ended'
  await startAndTick(latest)
  expectCalls(1, 1)
  const finishCovered = async (refreshes: number) => {
    await setRoute(false, rerender)
    await act(async () => pending.resolve({}))
    expect(refreshRequest).toHaveBeenCalledTimes(refreshes)
  }
  await finishCovered(1)
  await setRoute(true, rerender)
  await act(async () => pending.resolve({}))
  expectCalls(2, 2)
  await publishFrame()
  state.installerProgress = 'agentInFront'
  await startAndTick(latest, 15_000)
  expect(inspectRequest).toHaveBeenCalledTimes(3)
  await finishCovered(2)
})

it('rechecks once when delayed missing discovery flips actionable true without looping on extra frames', async () => {
  const { latest, rerender } = await mountInstall('available')
  expect(latest.card).toBeNull()
  expectCalls(0, 0)
  state.program = 'missing'
  await rerender()
  expect(latest.card).not.toBeNull()
  await publish(rerender)
  await publish(rerender)
  expectCalls(0, 1)
})

it('ignores an unchanged higher-revision cached snapshot after host restart until a new frame matches', async () => {
  const { latest, rerender } = await mountReady(100)
  state.installerProgress = 'ended'
  refreshRequest.mockResolvedValueOnce(revReply(2))
  await startAndTick(latest)
  await rerender()
  expectWorking(latest)
  expect(availabilityListeners.size).toBe(1)
  await publish(rerender, 'missing', 1)
  expectWorking(latest)
  await clearAvailable(latest, rerender, 2)
})

it('keeps tracking an unlisted newly created installer tab until observed listed and later ended', async () => {
  tabState.sessionTabs = []
  const { latest, rerender } = await mountReady()
  await startAndTick(latest)
  await rerender()
  expectCalls(0, 1)
  expectWorking(latest)
  await setRoute(false, rerender)
  expect(vi.getTimerCount()).toBe(0)
  await tickAndCheck(30_000, 0, 1)
  await setRoute(true, rerender)
  tabState.sessionTabs = [defaultTab]
  await tickAndCheck(3_000, 1, 1)
  expectWorking(latest)
  tabState.sessionTabs = []
  await tickAndCheck(3_000, 1, 2)
  await publish(rerender, 'missing')
  expect(latest.card?.card.failed).toBe(true)
})

it('offers Retry on return when the installer terminal closed while chat was hidden, even if never listed', async () => {
  const { latest, rerender } = await mountReady(1)
  const runHidden = async (rev: number, close?: boolean) => {
    refreshRequest.mockResolvedValueOnce(revReply(rev))
    await startInstall(latest)
    await setChat(false, rerender)
    await advance(6_000)
    if (close) {
      tabState.sessionTabs = []
    }
    await setChat(true, rerender)
  }
  await runHidden(2, true)
  expectCalls(0, 2)
  await publish(rerender, 'missing', 2)
  expect(latest.card?.card.failed).toBe(true)
  expect(latest.card?.card.action?.label).toBe('Try again')
  expectSettled()
  await tickAndCheck(30_000, 0, 2)
  // A tab closed before sessionTabs ever listed it settles after bounded visible checks.
  await runHidden(3)
  expectWorking(latest)
  await advance(3_000)
  expectWorking(latest)
  await tickAndCheck(3_000, 0, 3)
  await publish(rerender, 'missing', 3)
  expect(latest.card?.card.failed).toBe(true)
  expectSettled()
})

it('announces hero status changes in a polite live region without wrapping actions', () => {
  const t = (_key: string, fallback: string) => fallback
  const install: MobileAgentInstall = {
    agent: 'gemini',
    card: mobileTerminalInstallCard('Gemini', 'running', true, t),
    busy: false,
    act: vi.fn()
  }
  let renderer: ReactTestRenderer | undefined
  act(() => void (renderer = create(createElement(MobileNativeChatInstallHero, { install }))))
  const regions = renderer!.root.findAll(
    (n) => n.props.accessibilityLiveRegion === 'polite' && n.props['aria-live'] === 'polite'
  )
  expect(regions).toHaveLength(1)
  expect(regions[0]!.findAllByType(Text).map((n) => n.props.children)).toContain(install.card.title)
  expect(regions[0]!.findAllByType(LoadingSpinner)).toHaveLength(0)
  expect(renderer!.root.findAllByType(LoadingSpinner)).toHaveLength(1)
  act(() => renderer?.unmount())

  // Download progress stays outside the polite live region in both hero and strip.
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
    const regions = view!.root.findAll(
      (node) =>
        node.props.accessibilityLiveRegion === 'polite' && node.props['aria-live'] === 'polite'
    )
    expect(regions).toHaveLength(1)
    const liveTexts = regions[0]!.findAllByType(Text).map((node) => node.props.children)
    expect(liveTexts).toContain(downloadingCard.title)
    expect(liveTexts).not.toContain('25%')
    act(() => view?.unmount())
  }
})

it('gates managed install subscription admission on route and foreground visibility', async () => {
  state.program = 'installable'
  state.managedRuntime = true
  const { rerender, unmount } = await mountInstall()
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
