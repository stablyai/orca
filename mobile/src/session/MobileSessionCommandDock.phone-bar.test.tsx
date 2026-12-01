import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createBridgeRpcClient } from '../mobile-web-shell/bridge/bridge-rpc-client'
import { RpcClientProvider } from '../transport/connection/client-context.web'
import { createMobileDictationMeter } from '../hooks/mobile-dictation-meter'
import { useMobileImageAttachment } from '../files/attachments/use-mobile-image-attachment'
import type { MediaPicker } from '../platform/media-picking/media-picker-contract'
import type { MobileSessionController } from './use-mobile-session-controller'
import { MobileSessionCommandDock } from './MobileSessionCommandDock'

// Installed phones show sessions as the page in the app's WebView, so the dock runs as the page build.
const screen = vi.hoisted(() => ({ width: 375, height: 667, keysInRail: false, keyboardLift: 0 }))
const rail = vi.hoisted(() => ({ openMoreKeys: vi.fn() }))
const pickImages = vi.hoisted(() => vi.fn<MediaPicker['pickImages']>())
vi.mock('../platform/media-picking/media-picker', () => ({
  useMediaPicker: () => ({ pickImages })
}))
// The session route's Back and blur, as the dock registers them.
type Route = { back: (() => boolean) | null; focusEffects: (() => void | (() => void))[] }
const route = vi.hoisted((): Route => ({ back: null, focusEffects: [] }))
vi.mock('expo-router', async () => {
  const { useEffect } = await import('react')
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      useEffect(() => {
        const cleanup = effect()
        route.focusEffects.push(() => cleanup)
        return cleanup
      }, [effect])
    }
  }
})
vi.mock('../navigation/use-back-claim', () => ({
  useBackClaim: (claim: (() => boolean) | null) => {
    route.back = claim
  }
}))
vi.mock('react-native', () => ({
  View: 'View',
  Platform: { OS: 'web', select: (o: Record<string, unknown>) => o.web },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove() {} }) },
  useWindowDimensions: () => ({
    width: screen.width,
    height: screen.height,
    fontScale: 1,
    scale: 2
  })
}))
// The page builder resolves this extensionless import to its .web module; do the same here.
vi.mock(
  '../terminal/session/accessory-keys/terminal-in-installed-app',
  () => import('../terminal/session/accessory-keys/terminal-in-installed-app.web')
)
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' },
  Easing: { bezier: () => (t: number) => t },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value
}))
vi.mock('../theme/themed-styles', () => ({
  useThemedStyles: () => new Proxy({}, { get: () => ({}) })
}))
vi.mock('../components/composer-input/composer-input-styles', () => ({
  composerInputStylesSheet: {}
}))
vi.mock('../terminal/session/accessory-keys/terminal-dock-styles', () => ({
  terminalDockStylesSheet: {},
  PHONE_BAR_GAP: 8,
  PHONE_BAR_KEY_SIZE: 48,
  PHONE_BAR_PADDING: 8,
  PHONE_DOCK_BORDER_WIDTH: 1,
  PHONE_DOCK_HEADING_GAP: 4,
  PHONE_DOCK_HEADING_HEIGHT: 20,
  PHONE_DOCK_PADDING: 8,
  TERMINAL_KEY_FONT_SIZE: 13
}))
vi.mock('../components/composer-input/TextField', () => ({ TextField: 'TextField' }))
vi.mock('../terminal/session/input-controls/MobileTerminalLiveInputStatus', () => ({
  MobileTerminalLiveInputStatus: 'LiveInputStatus'
}))
vi.mock('../terminal/session/input-controls/MobileTerminalInputActions', () => ({
  MobileTerminalInputActions: 'InputActions',
  MobileTerminalLeadingButton: 'LeadingButton'
}))
vi.mock('../terminal/session/accessory-keys/MobileSessionAccessoryKeys', () => ({
  MobileSessionAccessoryKeys: 'Keys'
}))
vi.mock('../terminal/session/accessory-keys/MobileTerminalMoreKeysSheet', () => ({
  MobileTerminalMoreKeysSheet: 'Sheet'
}))
vi.mock('../terminal/session/accessory-keys/use-session-terminal-key-rail', () => ({
  useSessionTerminalKeyRail: () => ({
    keysInRail: screen.keysInRail,
    moreKeysVisible: false,
    openMoreKeys: rail.openMoreKeys,
    closeMoreKeys: () => {}
  })
}))
vi.mock('../components/motion/sheet-motion-values', () => ({ SHEET_CURVE: [0, 0, 1, 1] }))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../terminal/session/input-controls/use-mobile-session-keyboard-lift', () => ({
  useMobileSessionKeyboardLift: () => screen.keyboardLift
}))
vi.mock('../terminal/session/input-controls/live-input-capture', () => ({
  useLiveInputCaptureText: () => ''
}))
vi.mock('../platform/keyboard/keyboard-persisting-taps', () => ({
  useKeyboardPersistingTaps: () => () => {}
}))
vi.mock('../dictation/mobile-dictation-live-context', async () => {
  const { createContext } = await import('react')
  return { MobileDictationLiveContext: createContext(null) }
})

// Every controller member the dock itself reads while rendering; the rest is only handed to the
// mocked children above, which never read it.
type DockFields = Pick<
  MobileSessionController,
  | 'activeMarkdownTab'
  | 'activeFileTab'
  | 'activeBrowserTab'
  | 'showNativeChat'
  | 'dockBottomInset'
  | 'insets'
  | 'canSend'
  | 'dictation'
  | 'activeHandle'
  | 'activeSessionTab'
  | 'hostId'
  | 'worktreeId'
  | 'isAttachmentBusy'
  | 'cancelPendingInlineAttachment'
  | 'terminalKeyboardMetrics'
  | 'selectModeActive'
  | 'showCustomKeyModal'
  | 'deleteKeyTarget'
  | 'dismissSoftwareKeyboard'
>
type Dictation = MobileSessionController['dictation']
const fields: DockFields = {
  activeMarkdownTab: null,
  activeFileTab: null,
  activeBrowserTab: null,
  showNativeChat: false,
  dockBottomInset: 0,
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
  canSend: true,
  activeHandle: 'term-1',
  activeSessionTab: {
    type: 'terminal',
    id: 'tab-1',
    title: 'Terminal',
    isActive: true,
    terminal: 'term-1'
  },
  hostId: 'host-1',
  worktreeId: 'worktree-1',
  isAttachmentBusy: false,
  cancelPendingInlineAttachment: vi.fn<MobileSessionController['cancelPendingInlineAttachment']>(),
  terminalKeyboardMetrics: new Map([
    ['term-1', { cursorY: 0, contentBottomRow: 0, rows: 25, altScreen: false, rowPitch: 20 }]
  ]),
  selectModeActive: false,
  showCustomKeyModal: false,
  deleteKeyTarget: null,
  dismissSoftwareKeyboard: vi.fn<MobileSessionController['dismissSoftwareKeyboard']>(),
  dictation: {
    status: 'idle',
    isStarting: false,
    isRecording: false,
    isProcessing: false,
    transcriptSoFar: '',
    error: null,
    failure: null,
    engine: null,
    start: vi.fn<Dictation['start']>(),
    stop: vi.fn<Dictation['stop']>(),
    retry: vi.fn<Dictation['retry']>(),
    cancel: vi.fn<Dictation['cancel']>(),
    meter: createMobileDictationMeter()
  }
}
function asController(overrides: Partial<DockFields> = {}) {
  const merged: DockFields = { ...fields, ...overrides }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `merged` is annotated with, so type-checked against, every controller member MobileSessionCommandDock reads while rendering (its destructure, dockBottomInset, sessionCommandDockShown's four and the open keys' geometry and close conditions); every other member only reaches the mocked children, the mocked keyboard-lift and live-capture hooks, or event handlers this test never fires.
  return merged as MobileSessionController
}
const controller = asController()

// The mocks render hosts by name, which the renderer's element type doesn't model.
const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  Object.assign(screen, { width: 375, height: 667, keysInRail: false, keyboardLift: 0 })
  Object.assign(route, { back: null, focusEffects: [] })
  vi.clearAllMocks()
  vi.useRealTimers()
})

function renderDock(inApp: boolean) {
  const dock = createElement(MobileSessionCommandDock, { controller, terminalHeight: 500 })
  const client = createBridgeRpcClient({ send: () => {}, onMessage: () => () => {} })
  act(() => {
    tree = create(inApp ? <RpcClientProvider client={client}>{dock}</RpcClientProvider> : dock)
  })
  const keys = tree!.root.findAll((node) => isHost(node, 'Keys'))
  const sheet = tree!.root.find((node) => isHost(node, 'Sheet'))
  return {
    variant: keys[0]?.props.variant,
    keyRows: keys.length,
    sheetPhoneBar: sheet.props.phoneBar
  }
}

it('gives the installed app on a phone the fixed bar, though its sessions run as the page', () => {
  expect(renderDock(true)).toEqual({ variant: 'phoneBar', keyRows: 1, sheetPhoneBar: true })
})

it('gives the installed app on a narrow phone the fixed bar', () => {
  Object.assign(screen, { width: 320, height: 568 })
  expect(renderDock(true).variant).toBe('phoneBar')
})

it('keeps the scrolling row on a tablet', () => {
  Object.assign(screen, { width: 1024, height: 1366 })
  expect(renderDock(true)).toEqual({ variant: 'row', keyRows: 1, sheetPhoneBar: false })
})

it('leaves the keys to the Duo rail', () => {
  screen.keysInRail = true
  expect(renderDock(true).keyRows).toBe(0)
})

it('keeps the scrolling row for a page with no app bridge', () => {
  expect(renderDock(false)).toEqual({ variant: 'row', keyRows: 1, sheetPhoneBar: false })
})

// The installed app's dock on a phone, with its open keys driven through the bar's More.
function renderPhoneDock(overrides: Partial<DockFields> = {}, terminalHeight = 500) {
  const client = createBridgeRpcClient({ send: () => {}, onMessage: () => () => {} })
  const overlaps: number[] = []
  const element = (next: Partial<DockFields>, height: number) => (
    <RpcClientProvider client={client}>
      <MobileSessionCommandDock
        controller={asController(next)}
        terminalHeight={height}
        onOverlapChange={(overlap) => overlaps.push(overlap)}
      />
    </RpcClientProvider>
  )
  act(() => {
    tree = create(element(overrides, terminalHeight))
  })
  const bar = () => tree!.root.find((node) => isHost(node, 'Keys'))
  return {
    overlaps,
    dockHeight: (): number | null => bar().props.dockHeight,
    marginTop: (): number => {
      const dock = tree!.root.find((node) => isHost(node, 'AnimatedView'))
      return Object.assign({}, ...dock.props.style.flat()).marginTop
    },
    more: () => act(() => bar().props.onMoreKeys()),
    refocus: () => act(() => tree!.root.find((node) => isHost(node, 'TextField')).props.onFocus()),
    sheetVisible: (): boolean =>
      tree!.root.findAll((node) => isHost(node, 'Sheet'))[0]?.props.visible ?? false,
    update: (next: Partial<DockFields> = {}, height = terminalHeight) =>
      act(() => tree!.update(element(next, height)))
  }
}

it('opens the keys under the bar at their cap, taking no room from the terminal above', () => {
  const dock = renderPhoneDock({}, 700)
  expect(dock.dockHeight()).toBeNull()
  dock.more()
  // 700 pt of terminal less three 20 pt rows is past the 445 pt cap.
  expect(dock.dockHeight()).toBe(445)
  // The dock pulls itself up by what it adds, so the terminal's frame (and its PTY) keeps its size.
  expect(dock.marginTop()).toBe(-445)
  expect(dock.overlaps.at(-1)).toBe(445)
  dock.more()
  expect(dock.dockHeight()).toBeNull()
  expect(dock.overlaps.at(-1)).toBe(0)
})

it('lets a reopened inline dock start a fresh attachment while the canceled frame is still pending', async () => {
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  pickImages.mockImplementation(() => ({
    [Symbol.asyncIterator]: async function* () {}
  }))
  const client = createBridgeRpcClient({ send: () => {}, onMessage: () => () => {} })
  const activeHandleRef = { current: 'term-1' }
  const activeTabIdRef = { current: 'tab-1' }
  function Harness() {
    const attachment = useMobileImageAttachment({
      client,
      activeHandle: activeHandleRef.current,
      activeHandleRef,
      activeTabId: activeTabIdRef.current,
      activeTabIdRef,
      canSend: true,
      connState: 'connected',
      deviceTokenRef: { current: null },
      getActiveWorktreeConnectionId: async () => null,
      showToast: () => {},
      onError: () => {},
      onUploadStart: () => {}
    })
    return (
      <RpcClientProvider client={client}>
        <MobileSessionCommandDock
          controller={{ ...controller, ...attachment }}
          terminalHeight={500}
        />
      </RpcClientProvider>
    )
  }
  const bar = () => tree!.root.find((node) => isHost(node, 'Keys'))
  const more = () => act(() => bar().props.onMoreKeys())
  const choose = (source: 'library' | 'files'): Promise<void> => {
    let result = Promise.resolve()
    act(() => {
      result = bar().props.controller.attachImage(source, bar().props.onCollapseDock)
    })
    return result
  }

  try {
    act(() => {
      tree = create(<Harness />)
    })
    more()
    expect(bar().props.dockHeight).toBeGreaterThan(0)
    const photo = choose('library')
    expect(bar().props.dockHeight).toBeNull()
    expect(bar().props.controller.isAttachmentBusy).toBe(true)
    expect(pickImages.mock.calls).toEqual([])

    more()
    expect(bar().props.dockHeight).toBeGreaterThan(0)
    const busyAfterReopen = bar().props.controller.isAttachmentBusy
    const file = choose('files')
    let photoSettled = false
    await act(async () => {
      void photo.then(() => {
        photoSettled = true
      })
    })
    const photoSettledWithoutFrame = photoSettled
    const busyWhileFileWaits = bar().props.controller.isAttachmentBusy
    expect(pickImages.mock.calls).toEqual([])

    await act(async () => {
      // Deliver the old callback anyway to model late work, then deliver the new frame.
      for (const frame of frames) {
        frame(0)
      }
      await Promise.all([photo, file])
    })
    expect(pickImages.mock.calls).toEqual([['files']])
    expect(busyAfterReopen).toBe(false)
    expect(photoSettledWithoutFrame).toBe(true)
    expect(busyWhileFileWaits).toBe(true)
    expect(bar().props.controller.isAttachmentBusy).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps three terminal rows above the keyboard and the open keys', () => {
  screen.keyboardLift = 150
  const dock = renderPhoneDock()
  dock.more()
  expect(dock.dockHeight()).toBe(290)
  expect(fields.dismissSoftwareKeyboard).not.toHaveBeenCalled()
})

it.each([
  ['opens on keyboard dismissal while pending', null, 440],
  ['stays closed after keyboard dismissal times out', 'timeout', null],
  ['stays closed after the live field refocuses', 'refocus', null],
  ['stays closed after a second More tap', 'more', null]
] as const)('%s', (_name, cancel, expectedHeight) => {
  vi.useFakeTimers()
  screen.keyboardLift = 270
  const dock = renderPhoneDock()
  dock.more()
  expect(fields.dismissSoftwareKeyboard).toHaveBeenCalledTimes(1)
  expect(dock.dockHeight()).toBeNull()
  expect(route.back).toBeNull()
  if (cancel === 'timeout') {
    act(() => {
      vi.advanceTimersByTime(800)
    })
  } else if (cancel) {
    dock[cancel]()
  }
  screen.keyboardLift = 0
  dock.update()
  expect(dock.dockHeight()).toBe(expectedHeight)
})

it('uses height-only measurements to open, refit, and close without reopening', () => {
  const dock = renderPhoneDock()
  dock.update({}, 350)
  dock.more()
  expect(dock.dockHeight()).toBe(290)
  dock.update({}, 370)
  expect(dock.dockHeight()).toBe(310)
  dock.update({}, 348)
  expect(dock.dockHeight()).toBeNull()
  dock.update({}, 350)
  expect(dock.dockHeight()).toBeNull()
})

it('offers the sheet where there is no room even with the keyboard down', () => {
  const dock = renderPhoneDock({}, 348)
  dock.more()
  expect(dock.dockHeight()).toBeNull()
  expect(dock.sheetVisible()).toBe(true)
  expect(rail.openMoreKeys).not.toHaveBeenCalled()
})

it('closes when the keyboard later leaves less than one row, and stays closed', () => {
  const dock = renderPhoneDock()
  dock.more()
  screen.keyboardLift = 420
  dock.update()
  expect(dock.dockHeight()).toBeNull()
  screen.keyboardLift = 0
  dock.update()
  expect(dock.dockHeight()).toBeNull()
})

it.each<[string, Partial<DockFields>]>([
  ['another terminal', { activeHandle: 'term-2' }],
  ['a chat tab', { showNativeChat: true }],
  ['a selection', { selectModeActive: true }],
  ['the custom key dialog', { showCustomKeyModal: true }],
  [
    'the delete dialog',
    { deleteKeyTarget: { id: 'k', label: 'K', bytes: 'k', enter: false, visible: true } }
  ]
])('closes for %s and stays closed after', (_name, change) => {
  const dock = renderPhoneDock()
  dock.more()
  dock.update(change)
  if (!change.showNativeChat) {
    expect(dock.dockHeight()).toBeNull()
  }
  dock.update()
  expect(dock.dockHeight()).toBeNull()
})

it('closes when the window turns into a tablet or the keys move to the rail', () => {
  const dock = renderPhoneDock()
  dock.more()
  screen.keysInRail = true
  dock.update()
  screen.keysInRail = false
  dock.update()
  expect(dock.dockHeight()).toBeNull()
})

it('takes Back while open, to close them', () => {
  const dock = renderPhoneDock()
  expect(route.back).toBeNull()
  dock.more()
  let handled = false
  act(() => {
    handled = route.back?.() ?? false
  })
  expect(handled).toBe(true)
  expect(dock.dockHeight()).toBeNull()
  expect(route.back).toBeNull()
})

it('closes when the session screen loses focus', () => {
  const dock = renderPhoneDock()
  dock.more()
  const cleanup = route.focusEffects.at(-1)?.()
  act(() => {
    if (typeof cleanup === 'function') {
      cleanup()
    }
  })
  expect(dock.dockHeight()).toBeNull()
})

it("leaves the tablet row's More to open the sheet", () => {
  Object.assign(screen, { width: 1024, height: 1366 })
  const dock = renderPhoneDock()
  dock.more()
  expect(rail.openMoreKeys).toHaveBeenCalledTimes(1)
  expect(dock.dockHeight()).toBeNull()
})
