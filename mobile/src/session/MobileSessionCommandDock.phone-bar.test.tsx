import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createBridgeRpcClient } from '../mobile-web-shell/bridge/bridge-rpc-client'
import { RpcClientProvider } from '../transport/connection/client-context.web'
import { createMobileDictationMeter } from '../hooks/mobile-dictation-meter'
import type { MobileSessionController } from './use-mobile-session-controller'
import { MobileSessionCommandDock } from './MobileSessionCommandDock'

// Installed phones show sessions as the page in the app's WebView, so the dock runs as the page build.
const screen = vi.hoisted(() => ({ width: 375, height: 667, keysInRail: false }))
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
  terminalDockStylesSheet: {}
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
    openMoreKeys: () => {},
    closeMoreKeys: () => {}
  })
}))
vi.mock('../components/motion/sheet-motion-values', () => ({ SHEET_CURVE: [0, 0, 1, 1] }))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../terminal/session/input-controls/use-mobile-session-keyboard-lift', () => ({
  useMobileSessionKeyboardLift: () => 0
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
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `fields` is annotated with, so type-checked against, every controller member MobileSessionCommandDock reads while rendering (its destructure, dockBottomInset and sessionCommandDockShown's four); every other member only reaches the mocked children, the mocked keyboard-lift and live-capture hooks, or event handlers this test never fires.
const controller = fields as MobileSessionController

// The mocks render hosts by name, which the renderer's element type doesn't model.
const isHost = (node: { type: unknown }, name: string): boolean => node.type === name

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  Object.assign(screen, { width: 375, height: 667, keysInRail: false })
})

function renderDock(inApp: boolean) {
  const dock = createElement(MobileSessionCommandDock, { controller })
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
