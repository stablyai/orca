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
    act(async () => {
      if (renderer) {
        renderer.update(createElement(View))
      } else {
        renderer = create(createElement(View))
      }
    })
  await rerender()
  const unmount = () => act(() => void renderer?.unmount())
  cleanups.push(unmount)
  return { latest, rerender, unmount }
}

const publishFrame = (chatProgram: 'missing' | 'available' = 'missing', revision?: number) => {
  snapshot = makeSnapshot(chatProgram, revision)
  return act(async () => availabilityListeners.forEach((listener) => listener()))
}
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const startInstall = (latest: { card: MobileAgentInstall | null }) => act(() => latest.card!.act())
const deferredRecord = () => {
  let resolve!: (value: Record<string, unknown>) => void
  return { promise: new Promise<Record<string, unknown>>((next) => (resolve = next)), resolve }
}
const revReply = (availabilityRevision: number) => ({
  ok: true,
  result: { agents: [], availabilityRevision }
})
const mountReady = async (revision?: number) => {
  const view = await mountInstall('missing', revision)
  await publishFrame('missing', revision)
  return view
}
const startAndTick = async (latest: { card: MobileAgentInstall | null }, ms = 3_000) => {
  await startInstall(latest)
  await advance(ms)
}
const expectSettled = () => {
  expect(availabilityListeners.size).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
}
const setRoute = (shown: boolean, rerender: () => Promise<void>) => {
  state.routeShown = shown
  return rerender()
}
const expectWorking = (latest: { card: MobileAgentInstall | null }) => {
  expect(latest.card?.card.failed).toBe(false)
  expect(latest.card?.card.working).toBe(true)
}
const clearAvailable = async (
  latest: { card: MobileAgentInstall | null },
  rerender: () => Promise<void>,
  revision?: number
) => {
  state.program = 'available'
  await publishFrame('available', revision)
  await rerender()
  await rerender()
  expect(latest.card).toBeNull()
  expect(availabilityListeners.size).toBe(0)
}
const untaggedPreReplyTimeout = async (
  latest: { card: MobileAgentInstall | null },
  rerender: () => Promise<void>
) => {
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

it('stops polling when switching to a ready chat and re-arms on return to missing view', async () => {
  const { latest, rerender } = await mountReady()
  expect(latest.card?.card.working).toBe(false)
  await startInstall(latest)
  expect(latest.card?.card.working).toBe(true)
  expect(vi.getTimerCount()).toBe(1)
  await advance(3_000)
  expect(inspectRequest).toHaveBeenCalledTimes(1)

  // Switching to a ready chat clears the polling interval without dropping the running install.
  state.phase = 'ready'
  await rerender()
  expect(latest.card).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  await advance(30_000)
  expect(inspectRequest).toHaveBeenCalledTimes(1)

  // Returning to the missing-agent view restores the running card, rechecks once, and re-arms polling.
  state.phase = undefined
  await rerender()
  expect(latest.card?.card.working).toBe(true)
  expect(inspectRequest).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(1)
  await advance(3_000)
  expect(inspectRequest).toHaveBeenCalledTimes(3)

  // Becoming available clears the running install record and stops polling.
  await clearAvailable(latest, rerender)
  expect(vi.getTimerCount()).toBe(0)
})

it('pauses 3 s inspection polling while the route is covered and rechecks once on return', async () => {
  const { latest, rerender } = await mountReady()
  await startInstall(latest)
  expect(vi.getTimerCount()).toBe(1)

  // Covering the route stops the 3 s inspection interval completely.
  await setRoute(false, rerender)
  expect(vi.getTimerCount()).toBe(0)
  await advance(30_000)
  expect(inspectRequest).toHaveBeenCalledTimes(0)

  // Returning to the visible route rechecks once immediately and re-arms polling.
  await setRoute(true, rerender)
  expect(inspectRequest).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(1)
})

it('correlates a pre-reply availability frame by revision and releases on RPC failure', async () => {
  let rev = 1
  refreshRequest.mockImplementation(async () => {
    rev += 1
    snapshot = makeSnapshot('missing', rev)
    availabilityListeners.forEach((listener) => listener())
    return revReply(rev)
  })
  const { latest, unmount } = await mountInstall('missing', rev)
  expect(refreshRequest).toHaveBeenCalledTimes(1)
  expectSettled()

  // An ended installer resolves immediately as failed when the correlated frame arrives before the reply.
  state.installerProgress = 'ended'
  await startAndTick(latest)
  expect(latest.card?.card.failed).toBe(true)
  expectSettled()

  // A failing refresh RPC releases its availability listener immediately.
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

  // An earlier unrelated pass publishes missing before the requested refresh replies with revision 3.
  snapshot = makeSnapshot('missing', 2)
  await act(async () => {
    availabilityListeners.forEach((listener) => listener())
    pending.resolve(revReply(3))
  })
  await rerender()
  expectWorking(latest)

  // The requested derivation's available frame clears the install cleanly.
  await clearAvailable(latest, rerender, 3)
})

it('keeps legacy untagged hosts working past an unrelated pre-reply timeout and rechecks on the next tick', async () => {
  const { latest, rerender } = await mountReady()
  state.installerProgress = 'ended'

  // Case 1: unrelated untagged pre-reply missing + 10 s timeout stays working, then available clears it.
  await untaggedPreReplyTimeout(latest, rerender)
  await clearAvailable(latest, rerender)

  // Case 2: legitimate early untagged missing times out safely, then the next poll tick resolves failed.
  state.program = 'missing'
  await rerender()
  await publishFrame()
  await untaggedPreReplyTimeout(latest, rerender)
  await advance(3_000)
  await publishFrame('missing')
  await rerender()
  expect(latest.card?.card.failed).toBe(true)
  expect(availabilityListeners.size).toBe(0)
})

it('skips follow-up refresh RPCs when the route is covered while awaiting inspection and re-enters on return', async () => {
  const { latest, rerender } = await mountReady()
  expect(refreshRequest).toHaveBeenCalledTimes(1)

  let pending = deferredRecord()
  inspectRequest.mockImplementation(() => (pending = deferredRecord()).promise)
  state.installerProgress = 'ended'
  await startAndTick(latest)
  expect(inspectRequest).toHaveBeenCalledTimes(1)

  // Covering the route before inspection finishes prevents the hidden follow-up refresh RPC.
  const finishCovered = async (expectedRefreshes: number) => {
    await setRoute(false, rerender)
    await act(async () => pending.resolve({}))
    expect(refreshRequest).toHaveBeenCalledTimes(expectedRefreshes)
  }
  await finishCovered(1)

  // Returning to the visible route re-enters inspection and runs the refresh while visible.
  await setRoute(true, rerender)
  expect(inspectRequest).toHaveBeenCalledTimes(2)
  await act(async () => pending.resolve({}))
  expect(refreshRequest).toHaveBeenCalledTimes(2)

  // Also guard the agentInFront branch if covered while awaiting inspection.
  await publishFrame()
  state.installerProgress = 'agentInFront'
  await startAndTick(latest, 15_000)
  expect(inspectRequest).toHaveBeenCalledTimes(3)
  await finishCovered(2)
})

it('rechecks once when delayed missing discovery flips actionable true without looping on extra frames', async () => {
  const { latest, rerender } = await mountInstall('available')
  expect(latest.card).toBeNull()
  expect(refreshRequest).toHaveBeenCalledTimes(0)
  state.program = 'missing'
  await rerender()
  expect(latest.card).not.toBeNull()
  expect(refreshRequest).toHaveBeenCalledTimes(1)
  for (let i = 0; i < 2; i++) {
    await publishFrame()
    await rerender()
  }
  expect(refreshRequest).toHaveBeenCalledTimes(1)
})

it('ignores an unchanged higher-revision cached snapshot after host restart until a new frame matches', async () => {
  const { latest, rerender } = await mountReady(100)
  state.installerProgress = 'ended'
  refreshRequest.mockResolvedValueOnce(revReply(2))
  await startAndTick(latest)
  await rerender()
  expectWorking(latest)
  expect(availabilityListeners.size).toBe(1)
  await publishFrame('missing', 1)
  await rerender()
  expectWorking(latest)
  await clearAvailable(latest, rerender, 2)
})

it('keeps tracking an unlisted newly created installer tab until observed listed and later ended', async () => {
  tabState.sessionTabs = []
  const { latest, rerender } = await mountReady()
  await startAndTick(latest)
  await rerender()
  expect(inspectRequest).toHaveBeenCalledTimes(0)
  expect(refreshRequest).toHaveBeenCalledTimes(1)
  expectWorking(latest)
  await setRoute(false, rerender)
  expect(vi.getTimerCount()).toBe(0)
  await advance(30_000)
  expect(inspectRequest).toHaveBeenCalledTimes(0)
  expect(refreshRequest).toHaveBeenCalledTimes(1)
  await setRoute(true, rerender)
  tabState.sessionTabs = [defaultTab]
  await advance(3_000)
  expect(inspectRequest).toHaveBeenCalledTimes(1)
  expectWorking(latest)
  tabState.sessionTabs = []
  await advance(3_000)
  expect(refreshRequest).toHaveBeenCalledTimes(2)
  await publishFrame('missing')
  await rerender()
  expect(latest.card?.card.failed).toBe(true)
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
  act(() => {
    renderer = create(createElement(MobileNativeChatInstallHero, { install }))
  })
  const liveRegions = renderer!.root.findAll(
    (node) =>
      node.props.accessibilityLiveRegion === 'polite' && node.props['aria-live'] === 'polite'
  )
  expect(liveRegions).toHaveLength(1)
  const region = liveRegions[0]!
  expect(region.findAllByType(Text).map((node) => node.props.children)).toContain(
    install.card.title
  )
  // Non-status controls stay outside the live region so progress/control churn is not announced.
  expect(region.findAllByType(LoadingSpinner)).toHaveLength(0)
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
