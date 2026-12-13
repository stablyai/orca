import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { translate } from '../i18n/mobile-i18n'
import { createLiveInputCapture } from '../terminal/session/input-controls/live-input-capture'
import { NO_STICKY_MODIFIERS } from '../terminal/key-input/terminal-sticky-modifiers'
import { MobileSessionCommandDock } from './MobileSessionCommandDock'
import { sessionCommandDockShown } from './mobile-session-command-dock-shown'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import type { MobileSessionController } from './use-mobile-session-controller'

const shellRailShownCalls: boolean[] = []

vi.mock('react-native', () => ({
  View: 'View',
  TextInput: 'TextInput',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
  useColorScheme: () => 'light',
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) }
}))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' },
  Easing: { bezier: () => (t: number) => t },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value
}))
vi.mock('expo-router', () => ({
  useFocusEffect: () => {}
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => translate
}))
vi.mock('../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => undefined
}))
vi.mock('../platform/keyboard/keyboard-occlusion', () => ({
  useKeyboardOcclusion: () => 0
}))
vi.mock('../platform/keyboard/keyboard-persisting-taps', () => ({
  useKeyboardPersistingTaps: () => ({ current: null })
}))
vi.mock('../terminal/session/accessory-keys/terminal-in-installed-app', () => ({
  useTerminalInInstalledApp: () => true
}))
vi.mock('../terminal/session/accessory-keys/shell-terminal-key-rail', () => ({
  useShellTerminalKeyRail: (shown: boolean) => {
    shellRailShownCalls.push(shown)
    return []
  }
}))
vi.mock('../components/composer-input/TextField', () => ({ TextField: 'TextField' }))
vi.mock('../components/composer-input/MessageBox', () => ({ MessageBox: 'MessageBox' }))
vi.mock('../terminal/session/input-controls/MobileTerminalLiveInputStatus', () => ({
  MobileTerminalLiveInputStatus: 'LiveStatus'
}))
vi.mock('../terminal/session/input-controls/MobileTerminalInputActions', () => ({
  MobileTerminalInputActions: 'InputActions',
  MobileTerminalKeyboardToggle: 'KeyboardToggle',
  MobileTerminalLeadingButton: 'LeadingButton'
}))
vi.mock('../terminal/session/accessory-keys/MobileSessionAccessoryKeys', () => ({
  MobileSessionAccessoryKeys: 'AccessoryKeys'
}))
vi.mock('../terminal/session/accessory-keys/MobileTerminalMoreKeysSheet', () => ({
  MobileTerminalMoreKeysSheet: 'MoreKeysSheet'
}))

const liveTerminalTab: MobileSessionTab = {
  type: 'terminal',
  id: 'tab-term',
  title: 'zsh',
  terminal: 'term-1',
  isActive: true
}

const pendingTerminalTab: MobileSessionTab = {
  type: 'terminal',
  id: 'tab-pending',
  title: 'zsh',
  terminal: null,
  isActive: true
}

const agentSessionTab: MobileSessionTab = {
  type: 'agent-session',
  id: 'tab-chat',
  title: 'Claude',
  sessionId: 'sess-1',
  agent: 'claude',
  isActive: true
}

const markdownTab: MobileSessionTab = {
  type: 'markdown',
  id: 'tab-md',
  title: 'README.md',
  filePath: '/repo/README.md',
  relativePath: 'README.md',
  isDirty: false,
  isActive: true,
  documentVersion: 'v1'
}

const fileTab: MobileSessionTab = {
  type: 'file',
  id: 'tab-file',
  title: 'index.ts',
  filePath: '/repo/index.ts',
  relativePath: 'index.ts',
  mode: 'edit',
  isDirty: false,
  isActive: true
}

const browserTab: MobileSessionTab = {
  type: 'browser',
  id: 'tab-browser',
  title: 'Preview',
  browserWorkspaceId: 'bw-1',
  browserPageId: 'bp-1',
  url: 'http://localhost:3000',
  loading: false,
  loadError: null,
  canGoBack: false,
  canGoForward: false,
  isActive: true
}

type DockControllerFields = Pick<
  MobileSessionController,
  | 'hostId'
  | 'worktreeId'
  | 'activeHandle'
  | 'activeHandleRef'
  | 'activeSessionTab'
  | 'showNativeChat'
  | 'dockBottomInset'
  | 'insets'
  | 'liveInputHiddenRef'
  | 'liveInputRef'
  | 'liveInputCapture'
  | 'bindLiveInputField'
  | 'handleLiveInputChange'
  | 'handleLiveInputKeyPress'
  | 'submitLiveInput'
  | 'focusLiveInput'
  | 'dismissSoftwareKeyboard'
  | 'dictationMode'
  | 'dictationEnabled'
  | 'canSend'
  | 'dictation'
  | 'liveDictationText'
  | 'cancelDictation'
  | 'handleDictationToggle'
  | 'handleDictationPressIn'
  | 'handleDictationPressOut'
  | 'isAttaching'
  | 'isAttachmentBusy'
  | 'attachImage'
  | 'terminalModes'
  | 'terminalKeyboardMetrics'
  | 'directionPadEnabled'
  | 'dockKeys'
  | 'showCustomKeyModal'
  | 'deleteKeyTarget'
  | 'selectModeActive'
  | 'toggleDisplayMode'
  | 'handleAccessoryKey'
  | 'cancelPendingInlineAttachment'
>
type DockKeys = MobileSessionController['dockKeys']

function makeController(overrides: {
  activeHandle: string | null
  activeSessionTab: MobileSessionTab | null
  showNativeChat?: boolean
}): MobileSessionController {
  const { activeHandle, activeSessionTab, showNativeChat = false } = overrides
  const fields: DockControllerFields = {
    hostId: 'host-1',
    worktreeId: 'wt-1',
    activeHandle,
    activeHandleRef: { current: activeHandle },
    activeSessionTab,
    showNativeChat,
    dockBottomInset: 0,
    insets: { top: 0, right: 0, bottom: 34, left: 0 },
    liveInputHiddenRef: { current: false },
    liveInputRef: { current: null },
    liveInputCapture: createLiveInputCapture(),
    bindLiveInputField: vi.fn<DockControllerFields['bindLiveInputField']>(),
    handleLiveInputChange: vi.fn<DockControllerFields['handleLiveInputChange']>(),
    handleLiveInputKeyPress: vi.fn<DockControllerFields['handleLiveInputKeyPress']>(),
    submitLiveInput: vi.fn<DockControllerFields['submitLiveInput']>(),
    focusLiveInput: vi.fn<DockControllerFields['focusLiveInput']>(),
    dismissSoftwareKeyboard: vi.fn<DockControllerFields['dismissSoftwareKeyboard']>(),
    dictationMode: 'toggle',
    dictationEnabled: true,
    canSend: activeHandle !== null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MobileSessionCommandDock only reads isStarting, isRecording, and isProcessing from dictation; leaf status/action components are mocked.
    dictation: {
      isStarting: false,
      isRecording: false,
      isProcessing: false
    } as DockControllerFields['dictation'],
    liveDictationText: '',
    cancelDictation: vi.fn<DockControllerFields['cancelDictation']>(),
    handleDictationToggle: vi.fn<DockControllerFields['handleDictationToggle']>(),
    handleDictationPressIn: vi.fn<DockControllerFields['handleDictationPressIn']>(),
    handleDictationPressOut: vi.fn<DockControllerFields['handleDictationPressOut']>(),
    isAttaching: false,
    isAttachmentBusy: false,
    attachImage: vi.fn<DockControllerFields['attachImage']>(),
    terminalModes: new Map(),
    terminalKeyboardMetrics: new Map(),
    directionPadEnabled: true,
    dockKeys: {
      modifiers: NO_STICKY_MODIFIERS,
      tapModifier: vi.fn<DockKeys['tapModifier']>(),
      takeModifiers: vi.fn<DockKeys['takeModifiers']>(() => NO_STICKY_MODIFIERS),
      chordInput: vi.fn<DockKeys['chordInput']>(() => null),
      sendKey: vi.fn<DockKeys['sendKey']>(),
      interceptTypedCharacter: vi.fn<DockKeys['interceptTypedCharacter']>(() => false)
    },
    showCustomKeyModal: false,
    deleteKeyTarget: null,
    selectModeActive: false,
    toggleDisplayMode: vi.fn<DockControllerFields['toggleDisplayMode']>(),
    handleAccessoryKey: vi.fn<DockControllerFields['handleAccessoryKey']>(),
    cancelPendingInlineAttachment: vi.fn<DockControllerFields['cancelPendingInlineAttachment']>()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: `fields` is type-checked against every controller property MobileSessionCommandDock, useSessionTerminalKeyRail, and usePhoneDockExpansion read; leaf child components are mocked.
  return fields as MobileSessionController
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  shellRailShownCalls.length = 0
})

describe('sessionCommandDockShown', () => {
  it('hides terminal input controls while tabs are loading, offline, empty, or pending a PTY handle', () => {
    // Initial tab load, offline, and empty workspace have no active tab or terminal handle.
    expect(
      sessionCommandDockShown({
        activeHandle: null,
        activeSessionTab: null,
        showNativeChat: false
      })
    ).toBe(false)

    // Pending terminal tab is still materializing its PTY handle.
    expect(
      sessionCommandDockShown({
        activeHandle: null,
        activeSessionTab: pendingTerminalTab,
        showNativeChat: false
      })
    ).toBe(false)

    // Even a stale handle must not expose the dock while the active tab is pending or non-terminal.
    expect(
      sessionCommandDockShown({
        activeHandle: 'term-1',
        activeSessionTab: pendingTerminalTab,
        showNativeChat: false
      })
    ).toBe(false)
    expect(
      sessionCommandDockShown({
        activeHandle: null,
        activeSessionTab: agentSessionTab,
        showNativeChat: false
      })
    ).toBe(false)
  })

  it('hides terminal input controls on non-terminal tabs and native chat views', () => {
    for (const tab of [markdownTab, fileTab, browserTab, agentSessionTab]) {
      expect(
        sessionCommandDockShown({
          activeHandle: 'term-1',
          activeSessionTab: tab,
          showNativeChat: false
        })
      ).toBe(false)
    }

    expect(
      sessionCommandDockShown({
        activeHandle: 'term-1',
        activeSessionTab: liveTerminalTab,
        showNativeChat: true
      })
    ).toBe(false)
  })

  it('shows terminal input controls once a live terminal is active', () => {
    expect(
      sessionCommandDockShown({
        activeHandle: 'term-1',
        activeSessionTab: liveTerminalTab,
        showNativeChat: false
      })
    ).toBe(true)

    // Handle-only fallback while a newly created or switched terminal awaits its tab snapshot row.
    expect(
      sessionCommandDockShown({
        activeHandle: 'term-1',
        activeSessionTab: null,
        showNativeChat: false
      })
    ).toBe(true)
  })
})

describe('MobileSessionCommandDock', () => {
  it('renders nothing while tabs load and mounts terminal controls once a terminal tab is active', () => {
    const loadingController = makeController({
      activeHandle: null,
      activeSessionTab: null
    })
    act(() => {
      tree = create(
        createElement(MobileSessionCommandDock, {
          controller: loadingController,
          terminalHeight: 600
        })
      )
    })

    expect(tree!.toJSON()).toBeNull()
    expect(loadingController.liveInputHiddenRef.current).toBe(false)
    expect(shellRailShownCalls.at(-1)).toBe(false)

    const readyTerminalController = makeController({
      activeHandle: 'term-1',
      activeSessionTab: liveTerminalTab
    })
    act(() => {
      tree!.update(
        createElement(MobileSessionCommandDock, {
          controller: readyTerminalController,
          terminalHeight: 600
        })
      )
    })

    expect(tree!.toJSON()).not.toBeNull()
    expect(readyTerminalController.liveInputHiddenRef.current).toBe(true)
    expect(shellRailShownCalls.at(-1)).toBe(true)

    const chatController = makeController({
      activeHandle: 'term-1',
      activeSessionTab: liveTerminalTab,
      showNativeChat: true
    })
    act(() => {
      tree!.update(
        createElement(MobileSessionCommandDock, {
          controller: chatController,
          terminalHeight: 600
        })
      )
    })

    expect(tree!.toJSON()).toBeNull()
    expect(chatController.liveInputHiddenRef.current).toBe(false)
    expect(shellRailShownCalls.at(-1)).toBe(false)
  })
})
