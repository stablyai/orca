import { Fragment, createElement, useState } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotGroupRoomRow } from '../../../../../src/shared/bots/groups/bot-group-room-order'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: () => Promise.resolve(false),
    addEventListener: () => ({ remove() {} }),
    announceForAccessibility: vi.fn()
  },
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  AppState: { addEventListener: () => ({ remove() {} }) },
  Easing: { linear: (v: number) => v, bezier: () => (t: number) => t },
  Image: Object.assign('Image', { getSize: vi.fn() }),
  Linking: { openURL: vi.fn() },
  Modal: 'Modal',
  Platform: { OS: 'ios', select: (map: Record<string, unknown>) => map.ios ?? map.default },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: {
    create: <T,>(styles: T): T => styles,
    hairlineWidth: 1,
    absoluteFill: {},
    absoluteFillObject: {},
    flatten: (s: unknown) => s
  },
  Text: 'Text',
  TextInput: 'TextInput',
  TouchableOpacity: 'TouchableOpacity',
  View: 'View',
  useColorScheme: () => 'light',
  useWindowDimensions: () => ({ width: 390, height: 844 })
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }))
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '1.0.0' } } }))
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }))
vi.mock('expo-file-system', () => ({}))
vi.mock('expo-haptics', () => ({ impactAsync: vi.fn(), ImpactFeedbackStyle: { Light: 'light' } }))
vi.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: vi.fn(),
  requestMediaLibraryPermissionsAsync: vi.fn()
}))
vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }))
vi.mock('expo-router', () => ({
  useRouter: () => ({ push: () => {}, back: () => {} }),
  useGlobalSearchParams: () => ({}),
  useLocalSearchParams: () => ({})
}))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: () => Promise.resolve(null),
  setItemAsync: () => Promise.resolve(),
  deleteItemAsync: () => Promise.resolve()
}))
vi.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 })
}))
vi.mock('react-native-gesture-handler', () => ({
  Gesture: {
    Pan: () => ({ onUpdate: () => ({ onEnd: () => ({}) }) }),
    Pinch: () => ({ onUpdate: () => ({ onEnd: () => ({}) }) }),
    Simultaneous: () => ({})
  },
  GestureDetector: ({ children }: { children?: React.ReactNode }) =>
    createElement(Fragment, null, children)
}))
vi.mock('react-native-reanimated', () => ({
  default: {
    View: 'AnimatedView',
    ScrollView: 'AnimatedScrollView',
    createAnimatedComponent: (c: unknown) => c
  },
  ReduceMotion: { Never: 'never', Always: 'always', System: 'system' },
  runOnJS: (fn: (...args: unknown[]) => unknown) => fn,
  useSharedValue: (v: unknown) => ({ value: v }),
  useAnimatedStyle: () => ({}),
  withTiming: (v: unknown) => v,
  withRepeat: (v: unknown) => v,
  cancelAnimation: () => {},
  Easing: { linear: (v: number) => v, bezier: () => (v: number) => v }
}))
vi.mock('react-native-svg', () => ({
  default: 'Svg',
  Svg: 'Svg',
  Path: 'Path',
  Circle: 'Circle',
  Rect: 'Rect',
  G: 'G'
}))
vi.mock('react-native-webview', () => ({ default: 'WebView', WebView: 'WebView' }))
vi.mock('../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback,
  useMobileUiLocale: () => 'en'
}))

import { MobileBotGroupApprovalDock } from '../../../bots/MobileBotGroupApprovalDock'
import { MobileBotGroupPost } from '../../../bots/MobileBotGroupPost'
import { MobileBotItemQuestionLines } from '../../../bots/items/MobileBotItemQuestionLines'
import { MobileMarkdownCodeBlock } from '../../../components/markdown/blocks/MobileMarkdownCodeBlock'
import { MobileNativeChatPermissionContext } from '../input/prompts/MobileNativeChatPermissionContext'
import { MobileNativeChatRowOverlaysHost } from './message-actions/MobileNativeChatRowOverlaysHost'
import { Prose } from './message-content/MobileNativeChatProse'
import {
  MobileNativeChatReasoningBody,
  MobileNativeChatReasoningRow
} from './message-content/MobileNativeChatReasoningRow'
import {
  MobileChatCodeWrapsContext,
  MobileNativeChatDisclosureContext,
  useMobileNativeChatDisclosures
} from './viewport/mobile-native-chat-disclosure-store'

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function findWrapButtons(root: ReactTestInstance): ReactTestInstance[] {
  return root.findAll(
    (node) =>
      String(node.type) === 'Pressable' &&
      (node.props.accessibilityLabel === 'Disable line wrap' ||
        node.props.accessibilityLabel === 'Wrap lines')
  )
}

function findButtonByText(root: ReactTestInstance, label: string): ReactTestInstance[] {
  return root.findAll(
    (node) =>
      String(node.type) === 'Pressable' &&
      node.props.accessibilityRole === 'button' &&
      node.findAll((child) => String(child.type) === 'Text' && child.children.join('') === label)
        .length > 0
  )
}

const CODE_FENCE = '```sh\necho "very-long-command --flag-alpha --flag-beta --end-marker"\n```'

function ChatHost({ children }: { children: React.ReactNode }) {
  const store = useMobileNativeChatDisclosures('chat-wrap-surfaces')
  return (
    <MobileNativeChatRowOverlaysHost
      conversation={{ surfaceId: 's1', sessionId: 'sess-1' }}
      linkOpenMode="ask"
    >
      <MobileNativeChatDisclosureContext.Provider value={store}>
        {children}
      </MobileNativeChatDisclosureContext.Provider>
    </MobileNativeChatRowOverlaysHost>
  )
}

describe('Mobile chat code wrapping surfaces and thought retention', () => {
  it('retains a thought unwrap choice across close/reopen and from live body to finished row', () => {
    let setPhase!: (phase: 'live' | 'finished') => void
    function Harness() {
      const [phase, setP] = useState<'live' | 'finished'>('live')
      const [open, setOpen] = useState(true)
      setPhase = setP
      return (
        <ChatHost>
          {phase === 'live' ? (
            <MobileNativeChatReasoningBody
              positionKey="reasoning:t-1"
              markdown={CODE_FENCE}
              streaming
              fontScale={1}
            />
          ) : (
            <MobileNativeChatReasoningRow
              message={{ id: 't-1', state: 'completed', timestamp: 1000 }}
              markdown={CODE_FENCE}
              fontScale={1}
              expanded={open}
              onToggle={() => setOpen((v) => !v)}
            />
          )}
        </ChatHost>
      )
    }

    act(() => {
      renderer = create(<Harness />)
    })

    // Live thought starts wrapped; unwrap it.
    expect(findWrapButtons(renderer!.root)[0]!.props.accessibilityLabel).toBe('Disable line wrap')
    act(() => findWrapButtons(renderer!.root)[0]!.props.onPress())
    expect(findWrapButtons(renderer!.root)[0]!.props.accessibilityLabel).toBe('Wrap lines')

    // Transition to finished thought row with same reasoning key: still unwrapped.
    act(() => setPhase('finished'))
    expect(findWrapButtons(renderer!.root)[0]!.props.accessibilityLabel).toBe('Wrap lines')

    // Close thought (body unmounts), then reopen: still unwrapped.
    const findThoughtToggle = () =>
      renderer!.root.findAll(
        (node) =>
          String(node.type) === 'Pressable' &&
          typeof node.props.accessibilityState?.expanded === 'boolean'
      )[0]!
    act(() => findThoughtToggle().props.onPress())
    expect(findWrapButtons(renderer!.root)).toHaveLength(0)
    act(() => findThoughtToggle().props.onPress())
    expect(findWrapButtons(renderer!.root)[0]!.props.accessibilityLabel).toBe('Wrap lines')
  })

  it('isolates identical blocks between a thought and its reply, and between sibling fences', () => {
    const twoFences = `${CODE_FENCE}\n\n${CODE_FENCE}`
    act(() => {
      renderer = create(
        <ChatHost>
          <MobileNativeChatReasoningRow
            message={{ id: 'm-iso', state: 'completed', timestamp: 1000 }}
            markdown={twoFences}
            fontScale={1}
            expanded
            onToggle={() => {}}
          />
          <Prose
            rowKey="m-iso:text:0"
            block={{ type: 'text', text: CODE_FENCE }}
            text={CODE_FENCE}
            fontScale={1}
          />
        </ChatHost>
      )
    })

    const initial = findWrapButtons(renderer!.root)
    expect(initial).toHaveLength(3)
    expect(initial.map((b) => b.props.accessibilityLabel)).toEqual([
      'Disable line wrap',
      'Disable line wrap',
      'Disable line wrap'
    ])

    // Unwrapping first fence in thought leaves sibling thought fence and reply fence wrapped.
    act(() => findWrapButtons(renderer!.root)[0]!.props.onPress())
    expect(findWrapButtons(renderer!.root).map((b) => b.props.accessibilityLabel)).toEqual([
      'Wrap lines',
      'Disable line wrap',
      'Disable line wrap'
    ])
  })

  it('wraps docked approval plans and group approvals', () => {
    act(() => {
      renderer = create(
        <>
          <MobileNativeChatRowOverlaysHost
            conversation={{ surfaceId: 's1', sessionId: 'sess-1' }}
            linkOpenMode="ask"
          >
            <MobileNativeChatPermissionContext
              permission={{
                title: 'Approve plan',
                toolName: 'ExitPlanMode',
                subject: { kind: 'plan', text: CODE_FENCE },
                options: [{ label: 'Allow', send: 'allow' }]
              }}
              newerSubject={false}
            />
          </MobileNativeChatRowOverlaysHost>
          <MobileChatCodeWrapsContext value>
            <MobileBotGroupApprovalDock
              group={{ members: [{ botId: 'bot-1', sessionId: 'sess-g1' }] }}
              bots={[{ id: 'bot-1', name: 'Bot One' }]}
              sessions={
                new Map([
                  [
                    'sess-g1',
                    {
                      permission: {
                        title: 'Group plan',
                        toolName: 'ExitPlanMode',
                        subject: { kind: 'plan', text: CODE_FENCE },
                        options: [{ label: 'Allow', send: 'allow' }]
                      },
                      question: null,
                      respondPermission: async () => true,
                      respondQuestion: async () => true,
                      cancelPrompt: async () => true
                    }
                  ]
                ])
              }
            />
          </MobileChatCodeWrapsContext>
        </>
      )
    })

    expect(findWrapButtons(renderer!.root).map((b) => b.props.accessibilityLabel)).toEqual([
      'Disable line wrap',
      'Disable line wrap'
    ])
  })

  it('keeps real bot item questions and plain Markdown blocks unwrapped outside chat', () => {
    act(() => {
      renderer = create(
        <>
          <MobileBotItemQuestionLines
            shape={{
              body: '',
              decisions: [
                {
                  question: CODE_FENCE,
                  replies: [
                    { label: 'Yes', recommended: true },
                    { label: 'No', recommended: false }
                  ]
                }
              ]
            }}
            askId="ask-1"
            waiting
          />
          <MobileMarkdownCodeBlock
            code="const preview = 'unwrapped'"
            language="ts"
            codeText={{ fontSize: 11, lineHeight: 16 }}
            textScale={1}
            sourceLine={1}
            fadeColor="transparent"
          />
        </>
      )
    })

    expect(findWrapButtons(renderer!.root).map((b) => b.props.accessibilityLabel)).toEqual([
      'Wrap lines',
      'Wrap lines'
    ])
  })

  it('wraps group posts, expands and collapses long owner posts independently, and keeps toggle stable', () => {
    const longLines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n')
    const longBody = `${CODE_FENCE}\n\n${longLines}\n\nFINAL-TRAILING-TOKEN`
    const makePost = (id: string, sequence: number): BotGroupRoomRow => ({
      id,
      groupId: 'g-1',
      sequence,
      author: { kind: 'owner' },
      text: longBody,
      createdAt: 1000,
      turns: []
    })
    const emptyUpdates = {
      read: () => undefined,
      subscribeKey: () => () => {}
    }
    const emptyFolders = new Map<string, string | undefined>()
    const noopClient: RpcClient = {
      sendRequest: async () => ({ id: '0', ok: true, result: null }),
      subscribe: () => () => {},
      updateTerminalSubscriptionViewport: () => {},
      getState: () => 'connected',
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => null,
      onStateChange: () => () => {},
      notifyForeground: () => {},
      close: () => {}
    }
    const post1 = makePost('post-1', 1)
    const post2 = makePost('post-2', 2)
    let setVisible!: (next: boolean) => void

    function GroupPostsHarness() {
      const [visible, setV] = useState(true)
      setVisible = setV
      return (
        <ChatHost>
          <MobileBotGroupPost
            message={post1}
            client={noopClient}
            botFolderById={emptyFolders}
            updates={emptyUpdates}
            visible={visible}
            fontScale={1}
            onStop={() => {}}
            onReply={() => {}}
            onOpenFile={() => {}}
          />
          <MobileBotGroupPost
            message={post2}
            client={noopClient}
            botFolderById={emptyFolders}
            updates={emptyUpdates}
            visible={visible}
            fontScale={1}
            onStop={() => {}}
            onReply={() => {}}
            onOpenFile={() => {}}
          />
        </ChatHost>
      )
    }

    act(() => {
      renderer = create(<GroupPostsHarness />)
    })

    // Both group post code blocks start wrapped.
    expect(findWrapButtons(renderer!.root).map((b) => b.props.accessibilityLabel)).toEqual([
      'Disable line wrap',
      'Disable line wrap'
    ])

    // Unrelated parent re-render keeps onToggleUserMessage stable so memoized message skips churn.
    const messageBefore = renderer!.root.findAll(
      (node) => typeof node.props.onToggleUserMessage === 'function'
    )
    expect(messageBefore).toHaveLength(2)
    const toggleBefore = messageBefore[0]!.props.onToggleUserMessage
    act(() => setVisible(false))
    const messageAfter = renderer!.root.findAll(
      (node) => typeof node.props.onToggleUserMessage === 'function'
    )
    expect(messageAfter[0]!.props.onToggleUserMessage).toBe(toggleBefore)

    // Measure folded content height so both long posts show "Show full message".
    const measuredViews = renderer!.root.findAll(
      (node) => String(node.type) === 'View' && typeof node.props.onLayout === 'function'
    )
    expect(measuredViews.length).toBeGreaterThanOrEqual(2)
    act(() => {
      for (const view of measuredViews) {
        view.props.onLayout({ nativeEvent: { layout: { height: 420 } } })
      }
    })

    const expandButtons = findButtonByText(renderer!.root, 'Show full message')
    expect(expandButtons).toHaveLength(2)

    // Expanding post 1 switches only post 1 to "Show less"; sibling post 2 stays collapsed.
    act(() => expandButtons[0]!.props.onPress())
    expect(findButtonByText(renderer!.root, 'Show less')).toHaveLength(1)
    expect(findButtonByText(renderer!.root, 'Show full message')).toHaveLength(1)

    // Collapsing post 1 restores "Show full message" on both.
    act(() => findButtonByText(renderer!.root, 'Show less')[0]!.props.onPress())
    expect(findButtonByText(renderer!.root, 'Show less')).toHaveLength(0)
    expect(findButtonByText(renderer!.root, 'Show full message')).toHaveLength(2)

    // Owner sent message code block toggles locally without affecting sibling post.
    act(() => findWrapButtons(renderer!.root)[0]!.props.onPress())
    expect(findWrapButtons(renderer!.root).map((b) => b.props.accessibilityLabel)).toEqual([
      'Wrap lines',
      'Disable line wrap'
    ])
  })
})
