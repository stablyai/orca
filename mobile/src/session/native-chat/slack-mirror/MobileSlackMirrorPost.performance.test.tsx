// STA-33541 (#77748):
// 1. Ordinary user messages (no Slack mirror context, or mirrored chat with no active post line)
//    must not subscribe to theme/i18n external stores, call useClipboardWriter, or mount
//    ActionSheetModal / failure sheets.
// 2. Active posting/failed posts must defer MobileSlackMirrorFailedSheet (and its clipboard,
//    theme, and i18n hooks) until opened and release those listeners once closed.
import type * as ReactModule from 'react'
import { createElement, Fragment } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import type * as ClipboardModule from '../../../platform/clipboard/clipboard'
import type { MobileSlackMirror } from './use-mobile-slack-mirror'

let activeStoreListeners = 0
type StoreSubscribe = (onStoreChange: () => void) => () => void
const wrappedSubscribers = new WeakMap<StoreSubscribe, StoreSubscribe>()

function wrapSubscribe(subscribe: StoreSubscribe): StoreSubscribe {
  let wrapped = wrappedSubscribers.get(subscribe)
  if (!wrapped) {
    wrapped = (onStoreChange) => {
      activeStoreListeners += 1
      const unsubscribe = subscribe(onStoreChange)
      return () => {
        activeStoreListeners -= 1
        unsubscribe()
      }
    }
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

let clipboardWriterCalls = 0
vi.mock('../../../platform/clipboard/clipboard', async (importOriginal) => {
  const actual = await importOriginal<typeof ClipboardModule>()
  return {
    ...actual,
    useClipboardWriter: () => {
      clipboardWriterCalls += 1
      return actual.useClipboardWriter()
    }
  }
})

vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: () => Promise.resolve(false),
    addEventListener: () => ({ remove() {} })
  },
  ActivityIndicator: 'ActivityIndicator',
  Alert: { alert: () => {} },
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  BackHandler: { addEventListener: () => ({ remove() {} }) },
  Keyboard: { dismiss: () => {}, addListener: () => ({ remove() {} }) },
  Modal: 'Modal',
  Platform: { OS: 'ios', select: (x: Record<string, unknown>) => x.ios ?? x.default },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: {
    create: (styles: unknown) => styles,
    hairlineWidth: 1,
    absoluteFill: {},
    absoluteFillObject: {}
  },
  Text: 'Text',
  View: 'View',
  useColorScheme: () => 'light',
  useWindowDimensions: () => ({ width: 390, height: 844 })
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(() => Promise.resolve(true)) }))
vi.mock('expo-haptics', () => ({
  notificationAsync: () => Promise.resolve(),
  NotificationFeedbackType: { Error: 'error' }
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
vi.mock('react-native-gesture-handler', () => {
  const chainable = (): unknown => {
    const target: Record<string, unknown> = {}
    const proxy: unknown = new Proxy(target, { get: () => () => proxy })
    return proxy
  }
  return {
    Gesture: { Native: chainable, Pan: chainable, Simultaneous: chainable },
    GestureDetector: ({ children }: { children?: React.ReactNode }) =>
      createElement(Fragment, null, children),
    GestureHandlerRootView: 'GestureHandlerRootView'
  }
})

let pendingTimings: (() => void)[] = []
function flushTimings() {
  const callbacks = pendingTimings
  pendingTimings = []
  for (const cb of callbacks) {
    cb()
  }
}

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
  useAnimatedScrollHandler: () => () => {},
  withTiming: (v: unknown, _config?: unknown, cb?: (finished: boolean) => void) => {
    if (cb) {
      pendingTimings.push(() => cb(true))
    }
    return v
  },
  cancelAnimation: () => {},
  Easing: { linear: (v: number) => v, bezier: () => (v: number) => v }
}))

const { ActionSheetModal } = await import('../../../components/sheets/ActionSheetModal')
const { MobileSlackMirrorContext } = await import('./use-mobile-slack-mirror')
const { MobileSlackMirrorPostLine, slackMirrorPostMarked } = await import('./MobileSlackMirrorPost')

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  activeStoreListeners = 0
  clipboardWriterCalls = 0
  pendingTimings = []
})

function userMessage(id: string, text = `Message ${id}`): NativeChatMessage {
  return {
    id,
    role: 'user',
    blocks: text ? [{ type: 'text', text }] : [],
    timestamp: null,
    source: 'transcript'
  }
}

function makeMirror(mirrorPosts: MobileSlackMirror['link']['mirrorPosts']): MobileSlackMirror {
  return {
    botName: 'Scout',
    link: {
      source: 'slack',
      externalId: 'T1:C1:1700000000.000100',
      sessionId: 'sess-1',
      bot: { botId: 'bot-1', kind: 'bot' },
      mirror: true,
      mirrorPosts
    },
    setOn: vi.fn(() => Promise.resolve()),
    post: vi.fn(() => Promise.resolve()),
    status: vi.fn(() => Promise.resolve(null)),
    openSheet: vi.fn()
  }
}

function renderMessages(messages: NativeChatMessage[], mirror: MobileSlackMirror | null) {
  const rows = createElement(
    Fragment,
    null,
    ...messages.map((message) =>
      createElement(
        Fragment,
        { key: message.id },
        slackMirrorPostMarked(message)(
          createElement('View', { testID: `bubble-${message.id}` }, message.id)
        ),
        createElement(MobileSlackMirrorPostLine, { message })
      )
    )
  )
  return createElement(MobileSlackMirrorContext.Provider, { value: mirror }, rows)
}

it('adds zero store subscriptions, clipboard writers, or sheets for ordinary user messages without Slack', () => {
  const messages = Array.from({ length: 100 }, (_, i) => userMessage(`u-${i}`))
  act(() => {
    renderer = create(renderMessages(messages, null))
  })

  expect(activeStoreListeners).toBe(0)
  expect(clipboardWriterCalls).toBe(0)
  expect(renderer!.root.findAllByType(ActionSheetModal)).toHaveLength(0)
})

it('adds zero store subscriptions, clipboard writers, or sheets for ordinary messages in a mirrored chat', () => {
  const messages = Array.from({ length: 100 }, (_, i) => userMessage(`m-${i}`))
  const mirror = makeMirror({
    'm-0': { state: 'posted', at: 1 },
    'm-1': { state: 'posted', at: 2 }
  })
  act(() => {
    renderer = create(renderMessages(messages, mirror))
  })

  expect(activeStoreListeners).toBe(0)
  expect(clipboardWriterCalls).toBe(0)
  expect(renderer!.root.findAllByType(ActionSheetModal)).toHaveLength(0)
})

it('defers failure sheet setup until opened and tears listeners down after close', () => {
  const posting = userMessage('p-1', 'Posting')
  const failed = userMessage('f-1', 'Too long')
  const quiet = userMessage('q-1', '')
  const mirror = makeMirror({
    'p-1': { state: 'posting', at: 1 },
    'f-1': { state: 'failed', at: 2, error: 'invalid_request' },
    'q-1': { state: 'failed', at: 3, error: 'empty' }
  })

  act(() => {
    renderer = create(renderMessages([posting, failed, quiet], mirror))
  })

  // Closed sheets: 0 ActionSheetModal mounts, 0 clipboard writers, and 8 listeners
  // (4 active visual pieces: f-1 bang, p-1 caption, f-1 caption, q-1 caption * 2 for theme + i18n).
  expect(clipboardWriterCalls).toBe(0)
  expect(renderer!.root.findAllByType(ActionSheetModal)).toHaveLength(0)
  expect(activeStoreListeners).toBe(8)

  // Opening the failed post's bang mounts one sheet and one clipboard writer.
  const [bang] = renderer!.root.findAll((node) => String(node.type) === 'Pressable')
  act(() => {
    bang!.props.onPress()
  })
  expect(renderer!.root.findAllByType(ActionSheetModal)).toHaveLength(1)
  expect(clipboardWriterCalls).toBe(1)

  // Clearing the failure keeps the sheet mounted mid-slide until BottomDrawer finishes closing.
  act(() => {
    renderer!.update(
      renderMessages(
        [posting, failed, quiet],
        makeMirror({
          'p-1': { state: 'posting', at: 1 },
          'q-1': { state: 'failed', at: 3, error: 'empty' }
        })
      )
    )
  })
  expect(renderer!.root.findAllByType(ActionSheetModal)).toHaveLength(1)
  act(() => {
    flushTimings()
  })
  expect(renderer!.root.findAllByType(ActionSheetModal)).toHaveLength(0)
  expect(activeStoreListeners).toBe(4)

  // Opening the quiet failure's caption mounts one sheet; dropping mirror context slides it away cleanly.
  const [quietButton] = renderer!.root.findAll((node) => String(node.type) === 'Pressable')
  act(() => {
    quietButton!.props.onPress()
  })
  expect(renderer!.root.findAllByType(ActionSheetModal)).toHaveLength(1)
  act(() => {
    renderer!.update(renderMessages([posting, failed, quiet], null))
  })
  expect(renderer!.root.findAllByType(ActionSheetModal)).toHaveLength(1)
  act(() => {
    flushTimings()
  })
  expect(renderer!.root.findAllByType(ActionSheetModal)).toHaveLength(0)
  expect(activeStoreListeners).toBe(0)
})
