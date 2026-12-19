// STA-29495 (#70474): every chat row subscribed twice to folded bot mail (in MobileNativeChatRowContent
// and again in MobileNativeChatMessage), even for rows that can never carry bot mail.
import type * as ReactModule from 'react'
import { createElement, Fragment } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'

let foldedMailNotifications = 0
type StoreSubscribe = (onStoreChange: () => void) => () => void
const wrappedSubscribers = new WeakMap<StoreSubscribe, StoreSubscribe>()

function wrapSubscribe(subscribe: StoreSubscribe): StoreSubscribe {
  let wrapped = wrappedSubscribers.get(subscribe)
  if (!wrapped) {
    wrapped = (onStoreChange) =>
      subscribe(() => {
        foldedMailNotifications += 1
        onStoreChange()
      })
    wrappedSubscribers.set(subscribe, wrapped)
  }
  return wrapped
}

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactModule>()
  return {
    ...actual,
    useSyncExternalStore: <T,>(
      subscribe: StoreSubscribe,
      getSnapshot: () => T,
      getServerSnapshot?: () => T
    ): T => actual.useSyncExternalStore(wrapSubscribe(subscribe), getSnapshot, getServerSnapshot)
  }
})

vi.mock('react-native', () => ({
  Animated: {
    Value: class {},
    timing: () => ({ start: () => {} }),
    loop: () => ({ start: () => {}, stop: () => {} }),
    View: 'AnimatedView'
  },
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  AppState: { addEventListener: () => ({ remove() {} }) },
  Easing: { linear: (v: number) => v, bezier: () => (v: number) => v },
  Image: 'Image',
  Linking: { openURL: () => Promise.resolve() },
  Modal: 'Modal',
  Platform: { OS: 'ios', select: (x: Record<string, unknown>) => x.ios ?? x.default },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1, absoluteFillObject: {} },
  Text: 'Text',
  TouchableOpacity: 'TouchableOpacity',
  View: 'View',
  useColorScheme: () => 'light',
  useWindowDimensions: () => ({ width: 390, height: 844 })
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
// A live step's glyph breathes through Reduce Motion and Animated, which this react-native mock leaves out.
vi.mock('../messages/MobileNativeChatBreathing', () => ({
  MobileNativeChatBreathing: 'MobileNativeChatBreathing'
}))
vi.mock('expo-clipboard', () => ({ setStringAsync: () => Promise.resolve() }))
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '1.0.0' } } }))
vi.mock('expo-router', () => ({ useRouter: () => ({ push: () => {}, back: () => {} }) }))
vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0,
  getItemAsync: () => Promise.resolve(null),
  setItemAsync: () => Promise.resolve(),
  deleteItemAsync: () => Promise.resolve()
}))
vi.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-US' }] }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: () => Promise.resolve(null),
    setItem: () => Promise.resolve(),
    removeItem: () => Promise.resolve()
  }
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
vi.mock('react-native-webview', () => ({ default: 'WebView', WebView: 'WebView' }))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView', createAnimatedComponent: (c: unknown) => c },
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

const { foldMobileBotRequestMail } = await import('../bot-cards/mobile-bot-request-folded-mail')
const { MobileNativeChatRowContent } = await import('./MobileNativeChatRowItemSource')

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function buildRows(): NativeChatMessage[] {
  const rows: NativeChatMessage[] = []
  for (let i = 0; i < 10; i += 1) {
    rows.push({
      id: `u-${i}`,
      role: 'user',
      blocks: [{ type: 'text', text: `User ${i}` }],
      timestamp: 1_000 + i,
      source: 'transcript'
    })
  }
  for (let i = 0; i < 10; i += 1) {
    rows.push({
      id: `t-${i}`,
      role: 'assistant',
      blocks: [
        { type: 'tool-call', name: 'Bash', callId: `c-${i}`, input: { command: 'ls' } },
        { type: 'tool-result', callId: `c-${i}`, output: 'ok', isError: false }
      ],
      timestamp: 2_000 + i,
      source: 'transcript'
    })
  }
  for (let i = 0; i < 16; i += 1) {
    rows.push({
      id: `a-${i}`,
      role: 'assistant',
      blocks: [{ type: 'text', text: `Reply ${i}` }],
      timestamp: 3_000 + i,
      source: 'transcript'
    })
  }
  for (let i = 0; i < 4; i += 1) {
    rows.push({
      id: `mail-row-${i}`,
      role: 'user',
      from: {
        kind: 'agent',
        senders: [],
        orchestration: {
          message: 'mail-notice',
          mailbox: 'owner',
          dispatchId: null,
          messages: [{ messageId: `mail-msg-${i}`, runId: `run-${i}`, from: `bot-${i}` }]
        }
      },
      blocks: [{ type: 'text', text: `Mail ${i}` }],
      timestamp: 4_000 + i,
      source: 'transcript'
    })
  }
  return rows
}

it('subscribes only once per bot-mail-eligible row and zero times for non-mail rows across 40 mounted rows', () => {
  const rows = buildRows()
  expect(rows).toHaveLength(40)

  act(() => {
    renderer = create(
      createElement(
        Fragment,
        null,
        rows.map((message) =>
          createElement(MobileNativeChatRowContent, {
            key: message.id,
            message,
            rowKey: message.id,
            scope: 'perf-folded-mail',
            rowGap: 16,
            source: null
          })
        )
      )
    )
  })

  // Publish an unrelated folded mail id to count active listeners registered on the folded-mail store.
  foldedMailNotifications = 0
  act(() => {
    foldMobileBotRequestMail(['unrelated-mail-probe'])
  })

  // Before the fix: 40 rows * 2 hooks = 80 listener notifications (72 non-mail + 8 mail).
  // After the fix: 0 for 36 non-mail rows + 1 each for 4 bot-mail rows = 4.
  expect(foldedMailNotifications).toBe(4)
})
