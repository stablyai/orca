// Data loss: closing the archive script prompt must stop a forced delete whose script is still being
// checked, from the moment the close starts. The real hook and sheet run; only native modules stand in.
import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrcaHookTrustDrawer } from '../../components/hook-trust/OrcaHookTrustDrawer'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/mount-fixture'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { rowDeletes } from '../../worktree/catalog/row-deletes'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenState } from '../use-host-screen-state'
import { useHostWorktreeDelete } from './use-host-worktree-delete'

type Pan = {
  begin: () => void
  update: (event: { translationY: number }) => void
  end: (event: { velocityY: number }) => void
}
type Phone = {
  ends: ((finished: boolean) => void)[]
  scrolledTo: number[]
  canSpeak: boolean
  spoken: string[]
}

const phone = vi.hoisted<Phone>(() => ({
  ends: [],
  scrolledTo: [],
  canSpeak: true,
  spoken: []
}))

vi.mock('react-native', () => ({
  Keyboard: { dismiss: () => {} },
  Modal: 'Modal',
  Platform: { OS: 'ios', select: (choices: { ios?: unknown }) => choices.ios },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {}, hairlineWidth: 1 },
  Text: 'Text',
  useWindowDimensions: () => ({ width: 400, height: 800 }),
  View: 'View'
}))
// Values land at once; what an animation runs at its end waits in `ends`.
vi.mock('react-native-reanimated', async () => {
  const { useRef } = await import('react')
  const animate = (to: number, _config: unknown, onEnd?: (finished: boolean) => void) => {
    if (onEnd) {
      phone.ends.push(onEnd)
    }
    return to
  }
  return {
    default: { View: 'View', ScrollView: 'ScrollView' },
    cubicBezier: () => '',
    Easing: { bezier: () => (value: number) => value },
    ReduceMotion: { Never: 'never' },
    cancelAnimation: () => {},
    runOnJS: (run: unknown) => run,
    useAnimatedScrollHandler: () => () => {},
    useAnimatedStyle: (style: () => unknown) => style(),
    useSharedValue: (value: unknown) => useRef({ value }).current,
    withSpring: animate,
    withTiming: animate
  }
})
vi.mock('react-native-gesture-handler', () => {
  const pan = () => {
    const gesture = {
      enabled: () => gesture,
      activeOffsetY: () => gesture,
      simultaneousWithExternalGesture: () => gesture,
      onBegin: (begin: unknown) => Object.assign(gesture, { begin }),
      onUpdate: (update: unknown) => Object.assign(gesture, { update }),
      onEnd: (end: unknown) => Object.assign(gesture, { end })
    }
    return gesture
  }
  return {
    Gesture: { Native: () => ({}), Pan: pan },
    GestureDetector: 'GestureDetector',
    GestureHandlerRootView: 'GestureHandlerRootView'
  }
})
vi.mock('lucide-react-native', () => ({
  ArrowUp: 'ArrowUp',
  Check: 'Check',
  ChevronDown: 'ChevronDown',
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  ChevronsUpDown: 'ChevronsUpDown',
  Play: 'Play',
  RotateCcw: 'RotateCcw',
  ShieldCheck: 'ShieldCheck',
  X: 'X'
}))
vi.mock('../../components/bottom-drawer/sheet-top-fade', () => ({ SheetTopFade: 'SheetTopFade' }))
vi.mock('../../components/motion/AutoHeight', () => ({ AutoHeight: 'AutoHeight' }))
vi.mock('../../layout/responsive-layout', () => ({
  useWindowLayout: () => ({ isWideLayout: false, modalMaxWidth: 0 })
}))
vi.mock('../../layout/nav-rail', () => ({ useNavRail: () => false }))
vi.mock('../../layout/side-safe-area', () => ({
  useWindowSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('../../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('../../platform/accessibility/accessibility-announcer', () => {
  const announce = async (message: string) => {
    if (phone.canSpeak) {
      phone.spoken.push(message)
    }
    return phone.canSpeak
  }
  return { useAccessibilityAnnouncer: () => announce }
})
vi.mock('../../platform/accessibility/use-reduced-motion', () => ({ useReduceMotion: () => false }))
vi.mock('../../platform/keyboard/keyboard-occlusion', () => ({
  currentSoftKeyboardHeight: () => 0,
  subscribeSoftKeyboard: () => () => {}
}))

const script = (version: string) => ({
  archiveTrust: { contentHash: `hash-${version}`, scriptContent: `script ${version}` }
})
const row = mountFixture<Worktree>({
  worktreeId: 'repo-1::/w/feature',
  repoId: 'repo-1',
  repo: 'marlin',
  displayName: 'feature',
  branch: 'feature'
})

let fake: FakeRpcClient
let deletes: ReturnType<typeof useHostWorktreeDelete>
let screen: ReactTestRenderer

const settle = (step: () => void) =>
  act(async () => {
    step()
    await new Promise((resolve) => setImmediate(resolve))
  })
const reply = (index: number, result: unknown) =>
  settle(() => fake.requests[index].resolve(rpcSuccess(String(index), result)))
const sent = () => fake.requests.map((request) => request.method)
const finishAnimations = () => settle(() => phone.ends.splice(0).forEach((onEnd) => onEnd(true)))

function press(label: string): Promise<void> {
  let node: ReactTestInstance | null = screen.root.find(
    ({ props }) => props.accessibilityLabel === label || props.children === label
  )
  while (node && String(node.type) !== 'Pressable') {
    node = node.parent
  }
  return settle(() => node?.props.onPress({ nativeEvent: { pageX: 0, pageY: 0 } }))
}
const drag = (distance: number) =>
  settle(() => {
    // The grabber's own gesture comes first.
    const pan: Pan = screen.root.findAll(({ type }) => String(type) === 'GestureDetector')[0].props
      .gesture
    pan.begin()
    pan.update({ translationY: 10 })
    pan.update({ translationY: distance })
    pan.end({ velocityY: 0 })
  })

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  phone.ends = []
  phone.scrolledTo = []
  phone.canSpeak = true
  phone.spoken = []
  fake = createFakeRpcClient()
  const client: RpcClient = {
    ...fake,
    getState: () => 'connected',
    getLastConnectedAt: () => 1
  }
  const state = mountFixture<HostScreenState>({
    clientRef: { current: client },
    desktopRepos: [{ id: 'repo-1' }],
    serverWorkspaces: { hosts: [], worktrees: [] },
    setActionError: () => {}
  })
  // Wired as HostScreenOverlays does.
  const Prompt = () => {
    deletes = useHostWorktreeDelete({
      client,
      clientForRow: () => client,
      fetchWorktrees: async () => {},
      hostId: 'mac',
      listElsewhere: true,
      state
    })
    const request = deletes.archiveTrustRequest
    return createElement(OrcaHookTrustDrawer, {
      visible: request !== null,
      prompt: request?.prompt ?? null,
      busy: request?.checking,
      onRunOnce: () => void deletes.approveArchiveTrust(false),
      onAlwaysTrust: () => void deletes.approveArchiveTrust(true),
      onDontRun: deletes.skipArchiveHook,
      onClose: deletes.cancelArchiveTrust,
      onDismissChange: (closing) => closing && deletes.cancelArchiveTrustCheck()
    })
  }
  act(() => {
    screen = create(createElement(Prompt), {
      createNodeMock: ({ type }) =>
        type === 'ScrollView'
          ? { scrollTo: ({ y }: { y: number }) => phone.scrolledTo.push(y) }
          : null
    })
  })
  await settle(() => void deletes.handleDeleteWorktree(row, true))
  await reply(0, script('A'))
  await reply(1, { ui: { trustedOrcaHooks: {} } })
  await finishAnimations()
  // Up long enough that a backdrop tap is no longer the second half of the one that opened it.
  vi.advanceTimersByTime(400)
  phone.scrolledTo = []
  phone.spoken = []
})

afterEach(() => {
  act(() => screen.unmount())
  vi.useRealTimers()
})

it.each([
  ['the backdrop or Back', () => press('Dismiss drawer')],
  ['a swipe', () => drag(400)]
])('stops a delete still being checked as soon as %s starts closing it', async (_way, close) => {
  await press('Run hooks')
  expect(sent()).toEqual(['repo.hooks', 'ui.get', 'repo.hooks'])
  await close()
  // The same script comes back while the sheet is still sliding away.
  await reply(2, script('A'))
  await finishAnimations()
  expect(sent()).toEqual(['repo.hooks', 'ui.get', 'repo.hooks'])
  expect(rowDeletes().get('mac')?.size).toBe(0)
  expect(deletes.archiveTrustRequest).toBeNull()
})

// Race: the sheet reports a close only once it has slid away, and the next question may be up by then.
it('leaves the next question open when the close before it ends late', async () => {
  const next = { ...row, worktreeId: 'repo-1::/w/next', displayName: 'next' }
  await settle(() => void deletes.handleDeleteWorktree(next, true))
  await reply(2, script('A'))
  await reply(3, { ui: { trustedOrcaHooks: {} } })
  await press('Run hooks')
  await press('Dismiss drawer')
  await reply(5, script('A'))
  await reply(6, { ui: { trustedOrcaHooks: {} } })
  expect(deletes.archiveTrustRequest?.item).toBe(next)
  expect(phone.spoken).toEqual(['Run archive script from marlin?\nnext'])
  await finishAnimations()
  expect(deletes.archiveTrustRequest?.item).toBe(next)
  expect(sent()).not.toContain('worktree.rm')
})

it('keeps checking when a drag springs back', async () => {
  await press('Run hooks')
  await drag(50)
  await reply(2, script('A'))
  expect(sent()).toEqual(['repo.hooks', 'ui.get', 'repo.hooks', 'ui.mutateOrcaHookTrust'])
  expect(phone.spoken).toEqual([])
})

it('shows and announces every changed script from its top', async () => {
  await press('Run hooks')
  await reply(2, script('B'))
  await reply(3, { ui: { trustedOrcaHooks: {} } })
  expect(deletes.archiveTrustRequest?.prompt.scriptContent).toBe('script B')
  expect(phone.scrolledTo).toEqual([0])
  expect(phone.spoken).toEqual(["marlin's archive script changed\nfeature"])
  await press('Run hooks')
  await reply(4, script('C'))
  await reply(5, { ui: { trustedOrcaHooks: {} } })
  expect(deletes.archiveTrustRequest?.prompt.scriptContent).toBe('script C')
  expect(phone.scrolledTo).toEqual([0, 0])
  // The same words again, or the second change would go unheard.
  expect(phone.spoken).toEqual([
    "marlin's archive script changed\nfeature",
    "marlin's archive script changed\nfeature"
  ])
  expect(sent()).not.toContain('worktree.rm')
})

it('gives every changed script a fresh live region when the phone cannot speak', async () => {
  phone.canSpeak = false
  const regions = () =>
    screen.root.findAll(
      ({ type, props }) => String(type) === 'View' && props.accessibilityLiveRegion === 'polite'
    )
  const textIn = (region: ReactTestInstance) =>
    region.find(({ type }) => String(type) === 'Text').props.children
  await press('Run hooks')
  await reply(2, script('B'))
  await reply(3, { ui: { trustedOrcaHooks: {} } })
  const [first] = regions()
  expect(textIn(first)).toBe("marlin's archive script changed\nfeature")
  await press('Run hooks')
  await reply(4, script('C'))
  await reply(5, { ui: { trustedOrcaHooks: {} } })
  const [second] = regions()
  expect(textIn(second)).toBe("marlin's archive script changed\nfeature")
  // Unchanged text in the same region would go unheard.
  expect(second === first).toBe(false)
})
