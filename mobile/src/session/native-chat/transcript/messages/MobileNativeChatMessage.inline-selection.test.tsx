import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatRowOverlaysContext } from '../message-actions/mobile-native-chat-row-overlays'
import { MobileNativeChatMessage } from './MobileNativeChatMessage'

vi.mock('react-native', () => ({
  Easing: { bezier: () => (t: number) => t },
  Image: 'Image',
  Platform: { OS: 'web', select: (opts: Record<string, unknown>) => opts.web ?? opts.default },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { absoluteFill: {}, create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }),
  View: 'View'
}))
vi.mock('react-native-reanimated', () => ({
  default: {
    View: 'AnimatedView',
    ScrollView: 'AnimatedScrollView',
    createAnimatedComponent: (component: unknown) => component
  },
  useSharedValue: (v: number) => ({ value: v }),
  useAnimatedStyle: () => ({}),
  withTiming: (v: number) => v,
  cubicBezier: () => ({}),
  Easing: { bezier: () => (t: number) => t },
  ReduceMotion: { Never: 'never' }
}))
vi.mock('react-native-gesture-handler', () => ({
  GestureDetector: 'GestureDetector',
  GestureHandlerRootView: 'GestureHandlerRootView',
  Gesture: { Pan: () => ({}), Native: () => ({}) }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => null
}))
vi.mock('expo-network', () => ({
  getNetworkStateAsync: vi.fn(async () => ({ isConnected: true })),
  addNetworkStateListener: vi.fn(() => ({ remove: vi.fn() }))
}))
vi.mock('expo-file-system', () => ({
  File: class {},
  Directory: class {},
  Paths: { cache: '', document: '' }
}))
vi.mock('expo-notifications', () => ({
  dismissNotificationAsync: vi.fn(async () => {}),
  getPresentedNotificationsAsync: vi.fn(async () => [])
}))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageCode: 'en', languageTag: 'en-US' }]
}))
vi.mock('expo-constants', () => ({
  default: { expoConfig: { version: '0.0.0' } }
}))
vi.mock('expo-haptics', () => ({
  selectionAsync: vi.fn(),
  impactAsync: vi.fn(),
  ImpactFeedbackStyle: { Light: 'light' }
}))
vi.mock('expo-clipboard', () => ({
  setStringAsync: vi.fn()
}))
vi.mock('expo-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() })
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn()
}))
vi.mock('../bot-cards/mobile-native-chat-bot-card-row', () => ({
  mobileNativeChatBotCardRow: () => null
}))
vi.mock('../MobileAutomationSavedRow', () => ({
  mobileAutomationRow: () => null
}))
vi.mock('./MobileNativeChatBotItemNoteRow', () => ({
  mobileNativeChatBotItemRow: () => null
}))
vi.mock('../agent-messages/MobileNativeChatAgentMessageCard', () => ({
  MobileNativeChatAgentMessageCard: () => null
}))
vi.mock('../tool-results/MobileNativeChatToolRun', () => ({
  ToolRun: () => null
}))
vi.mock('./MobileNativeChatUnsentNoticeUpdate', () => ({
  MobileNativeChatUnsentNoticeUpdate: () => null
}))
vi.mock('./MobileNativeChatTurnStatus', () => ({
  MobileNativeChatTurnStatus: () => null
}))
vi.mock('./MobileNativeChatSubagentGroup', () => ({
  MobileNativeChatSubagentGroup: () => null
}))
vi.mock('./MobileNativeChatBackgroundTaskRun', () => ({
  MobileNativeChatBackgroundTaskRun: () => null
}))
vi.mock('./MobileNativeChatAwaitingInputRow', () => ({
  MobileNativeChatAwaitingInputRow: () => null
}))
vi.mock('./MobileNativeChatResolutionReceipt', () => ({
  MobileNativeChatResolutionReceipt: () => null
}))
vi.mock('react-native-svg', () => ({
  default: 'Svg',
  Circle: 'Circle',
  Path: 'Path'
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  useSafeAreaFrame: () => ({ x: 0, y: 0, width: 390, height: 844 })
}))
vi.mock('../../../../platform/text-selection/inline-text-selection', () => ({
  INLINE_TEXT_SELECTION: true,
  inlineTextSelectionAllowed: () => true
}))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../preferences/native-chat-text-settings', () => ({
  useNativeChatProseText: () => ({ textScale: 1, lineSpacing: 1 })
}))
vi.mock(
  'lucide-react-native',
  () =>
    new Proxy(
      {},
      {
        has: (_target, prop) => prop !== 'then',
        get: (_target, prop) => (prop === 'then' ? undefined : String(prop))
      }
    )
)
vi.mock('../../../../components/code-presentation/MobileSourceCopyButton', () => ({
  chatActionButton: {},
  chatActionEnd: {},
  chatActionIcon: {},
  chatActionStart: {},
  MobileSourceCopyButton: () => null
}))
vi.mock('../message-content/MobileNativeChatMarkdown', () => ({
  MobileNativeChatMarkdown: (props: Record<string, unknown>) =>
    createElement('MobileNativeChatMarkdown', props)
}))
vi.mock('../../../../components/markdown/blocks/MobileMarkdownRemoteImageGate', () => ({
  MobileMarkdownRemoteImageGate: 'MobileMarkdownRemoteImageGate'
}))

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function renderMessage(message: NativeChatMessage, openActions = vi.fn()) {
  act(() => {
    renderer = create(
      createElement(
        MobileNativeChatRowOverlaysContext.Provider,
        { value: { openActions, openRewind: vi.fn() } },
        createElement(MobileNativeChatMessage, { message })
      )
    )
  })
  return { root: renderer!.root, openActions }
}

describe('MobileNativeChatMessage inline text selection on web', () => {
  it('enables rangeSelectable on assistant replies without long-press interception while keeping the More actions button', () => {
    const reply: NativeChatMessage = {
      id: 'reply-1',
      role: 'assistant',
      source: 'transcript',
      timestamp: 100,
      blocks: [{ type: 'text', text: 'Select this passage to comment.' }]
    }
    const { root, openActions } = renderMessage(reply)

    const markdown = root.find((node) => String(node.type) === 'MobileNativeChatMarkdown')
    expect(markdown.props.rangeSelectable).toBe(true)
    expect(markdown.props.onLongPress).toBeUndefined()

    const longPressWrappers = root.findAll(
      (node) => String(node.type) === 'Pressable' && typeof node.props.onLongPress === 'function'
    )
    expect(longPressWrappers).toHaveLength(0)

    const moreActionsButton = root.find(
      (node) =>
        String(node.type) === 'Pressable' && node.props.accessibilityLabel === 'More actions'
    )
    act(() => {
      moreActionsButton.props.onPress()
    })
    expect(openActions).toHaveBeenCalledWith(reply, 'press')
  })

  it('keeps onLongPress message actions enabled on user messages', () => {
    const userMessage: NativeChatMessage = {
      id: 'user-1',
      role: 'user',
      source: 'transcript',
      timestamp: 200,
      blocks: [{ type: 'text', text: 'Please inspect the diff.' }]
    }
    const { root, openActions } = renderMessage(userMessage)

    const markdown = root.find((node) => String(node.type) === 'MobileNativeChatMarkdown')
    expect(markdown.props.rangeSelectable).toBe(false)
    expect(typeof markdown.props.onLongPress).toBe('function')

    const longPressWrappers = root.findAll(
      (node) => String(node.type) === 'Pressable' && typeof node.props.onLongPress === 'function'
    )
    expect(longPressWrappers.length).toBeGreaterThan(0)
    act(() => {
      longPressWrappers[0]!.props.onLongPress()
    })
    expect(openActions).toHaveBeenCalledWith(userMessage, 'longPress', undefined)
  })
})
