// STA-29643 & STA-29644 (#71165):
// 1. Expanding a tool run must not mount hidden detail sheets (or their theme/locale store
//    subscriptions) for closed steps or closed subagent rows.
// 2. An open output sheet must read its host item once even as live sibling tool calls update
//    the run and rebuild MobileNativeChatRowContent's item-source context.
import type * as ReactModule from 'react'
import { createElement, Fragment } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  NativeChatBlock,
  NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { MobileNativeChatVisualSource } from '../../visual/mobile-native-chat-visual-read'
import type * as ItemReadModule from '../projection/mobile-native-chat-item-read'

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

vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: () => Promise.resolve(false),
    addEventListener: () => ({ remove() {} })
  },
  ActivityIndicator: 'ActivityIndicator',
  Alert: { alert: () => {} },
  BackHandler: { addEventListener: () => ({ remove() {} }) },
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
  Keyboard: { dismiss: () => {}, addListener: () => ({ remove() {} }) },
  Linking: { openURL: () => Promise.resolve() },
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
  TouchableOpacity: 'TouchableOpacity',
  View: 'View',
  useColorScheme: () => 'light',
  useWindowDimensions: () => ({ width: 390, height: 844 })
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('expo-clipboard', () => ({ setStringAsync: () => Promise.resolve() }))
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '1.0.0' } } }))
vi.mock('expo-haptics', () => ({
  impactAsync: () => Promise.resolve(),
  notificationAsync: () => Promise.resolve(),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
  NotificationFeedbackType: { Success: 'success', Error: 'error', Warning: 'warning' }
}))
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
vi.mock('react-native-gesture-handler', () => {
  const chainable = (): unknown => {
    const target: Record<string, unknown> = {}
    const proxy: unknown = new Proxy(target, {
      get: () => () => proxy
    })
    return proxy
  }
  return {
    Gesture: {
      Native: chainable,
      Pan: chainable,
      Simultaneous: chainable
    },
    GestureDetector: ({ children }: { children?: React.ReactNode }) =>
      createElement(Fragment, null, children),
    GestureHandlerRootView: 'GestureHandlerRootView'
  }
})
vi.mock('react-native-webview', () => ({ default: 'WebView', WebView: 'WebView' }))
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
    cb?.(true)
    return v
  },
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

const FULL_LONG_OUTPUT = 'a'.repeat(5_000)
const REVISED_LONG_OUTPUT = 'b'.repeat(5_000)

let hostItemReadCount = 0
let currentHostOutput = FULL_LONG_OUTPUT
vi.mock('../projection/mobile-native-chat-item-read', async (importOriginal) => {
  const actual = await importOriginal<typeof ItemReadModule>()
  return {
    ...actual,
    readMobileNativeChatItem: vi.fn(
      async (_source: MobileNativeChatVisualSource, itemId: string) => {
        hostItemReadCount += 1
        return {
          itemId,
          kind: 'tool-call',
          body: {
            kind: 'tool-call',
            toolCallId: 'call-0',
            toolName: 'Bash',
            state: 'completed',
            output: {
              head: currentHostOutput,
              truncated: false,
              byteLength: currentHostOutput.length
            }
          }
        }
      }
    )
  }
})

const { ToolRun } = await import('./MobileNativeChatToolRun')
const { MobileNativeChatToolLineSheet } = await import('./MobileNativeChatToolLineSheet')
const { MobileNativeChatSubagentGroup } = await import('../messages/MobileNativeChatSubagentGroup')
const { MobileNativeChatSubagentSheet } = await import('../messages/MobileNativeChatSubagentSheet')
const { MobileNativeChatRowContent } = await import('../projection/MobileNativeChatRowItemSource')

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  activeStoreListeners = 0
  hostItemReadCount = 0
  currentHostOutput = FULL_LONG_OUTPUT
})

function buildStepBlocks(count: number): NativeChatBlock[] {
  const blocks: NativeChatBlock[] = []
  for (let i = 0; i < count; i += 1) {
    blocks.push(
      {
        type: 'tool-call',
        name: 'Bash',
        callId: `call-${i}`,
        input: { command: `echo step-${i}` },
        state: 'completed'
      },
      {
        type: 'tool-result',
        callId: `call-${i}`,
        output: `step-${i} output`,
        isError: false
      }
    )
  }
  return blocks
}

it('mounts zero hidden tool sheets and subagent sheets while steps are closed (STA-29643)', () => {
  const blocks = buildStepBlocks(20)
  activeStoreListeners = 0
  act(() => {
    renderer = create(
      createElement(
        Fragment,
        null,
        createElement(ToolRun, {
          blocks,
          disclosureId: 'run-perf',
          flat: true,
          fontScale: 1
        }),
        createElement(MobileNativeChatSubagentGroup, {
          block: {
            type: 'subagent-group',
            groupId: 'grp-1',
            agents: [
              {
                id: 'sub-1',
                label: 'Explorer',
                state: 'completed',
                lastMessage: 'Found 3 files.'
              }
            ]
          },
          fontScale: 1
        })
      )
    )
  })

  expect(renderer!.root.findAllByType(MobileNativeChatToolLineSheet)).toHaveLength(0)
  expect(renderer!.root.findAllByType(MobileNativeChatSubagentSheet)).toHaveLength(0)
  // 20 closed tool lines * 4 (styles + colors + locale + launched task) + ToolRun/Subagent rows
  // (~98 total, +20 over the original 80 cap for per-callId task subscriptions); before fix, 20
  // hidden tool sheets + 1 hidden subagent sheet added ~65 extra store subscriptions on top (~163).
  const closedListeners = activeStoreListeners
  expect(closedListeners).toBeLessThanOrEqual(100)

  // Opening one step mounts only its sheet; closing tears it and its listeners back down to baseline.
  const firstStep = renderer!.root.findAll(
    (node) =>
      String(node.type) === 'Pressable' && node.props.accessibilityHint === 'Opens its details'
  )[0]!
  act(() => {
    firstStep.props.onPress()
  })
  expect(renderer!.root.findAllByType(MobileNativeChatToolLineSheet)).toHaveLength(1)

  const openSheet = renderer!.root.findByType(MobileNativeChatToolLineSheet)
  act(() => {
    openSheet.props.onClose()
  })
  expect(renderer!.root.findAllByType(MobileNativeChatToolLineSheet)).toHaveLength(0)
  expect(activeStoreListeners).toBe(closedListeners)
})

it('reads the host item once across live run updates while an output sheet is open (STA-29644)', async () => {
  const client = createFakeRpcClient()
  const firstCall: NativeChatMessage = {
    id: 'msg-0',
    role: 'assistant',
    blocks: [
      {
        type: 'tool-call',
        name: 'Bash',
        callId: 'call-0',
        input: { command: 'pnpm test' },
        state: 'completed'
      },
      {
        type: 'tool-result',
        callId: 'call-0',
        output: 'head… (4096 bytes)',
        fullOutputItemId: 'item-full-0',
        isError: false
      }
    ],
    timestamp: 1_000,
    source: 'transcript'
  }
  const load = async () => {}

  // Render an already-expanded flat run with the first clipped tool output and open its sheet.
  const renderFlatWithWorkRun = (workRun: NativeChatMessage[]) =>
    createElement(MobileNativeChatRowContent, {
      message: firstCall,
      workRun,
      rowKey: 'run-live',
      scope: 'live-read-perf',
      turnExpanded: true,
      source: {
        client,
        sessionId: 'sess-1',
        load,
        details: workRun.map((m) => ({ id: m.id, raw: undefined, state: null }))
      }
    })

  await act(async () => {
    renderer = create(renderFlatWithWorkRun([firstCall]))
  })

  // Tap the first tool step to open its detail sheet.
  const stepButton = renderer!.root.find(
    (node) =>
      String(node.type) === 'Pressable' &&
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityHint === 'Opens its details'
  )
  await act(async () => {
    stepButton.props.onPress()
  })
  expect(hostItemReadCount).toBe(1)

  // Copy receives the entire 5,000-char output while display stays capped at 4,000 chars until tapped.
  const openSheet = renderer!.root.findByType(MobileNativeChatToolLineSheet)
  expect(openSheet.props.output).toBe(FULL_LONG_OUTPUT)
  const textValues = (scope: typeof openSheet) =>
    scope.findAll((node) => String(node.type) === 'Text').map((node) => node.children.join(''))
  expect(textValues(openSheet)).toContain(`${'a'.repeat(4_000)}…`)
  expect(textValues(openSheet)).not.toContain(FULL_LONG_OUTPUT)

  // Expanding display reveals the full 5,000-char output locally with zero extra host reads.
  const showFullButton = openSheet.find(
    (node) => String(node.type) === 'Pressable' && textValues(node).includes('Show full output')
  )
  await act(async () => {
    showFullButton.props.onPress()
  })
  expect(hostItemReadCount).toBe(1)
  expect(textValues(openSheet)).toContain(FULL_LONG_OUTPUT)

  // Append 5 live sibling tool calls to the same run, rebuilding row item-source context each time.
  const runMessages: NativeChatMessage[] = [firstCall]
  for (let i = 1; i <= 5; i += 1) {
    runMessages.push({
      id: `msg-${i}`,
      role: 'assistant',
      blocks: [
        {
          type: 'tool-call',
          name: 'Bash',
          callId: `call-${i}`,
          input: { command: `echo sibling-${i}` },
          state: 'completed'
        },
        {
          type: 'tool-result',
          callId: `call-${i}`,
          output: `sibling-${i}`,
          isError: false
        }
      ],
      timestamp: 1_000 + i,
      source: 'transcript'
    })
    await act(async () => {
      renderer!.update(renderFlatWithWorkRun([...runMessages]))
    })
  }

  expect(hostItemReadCount).toBe(1)

  // Updating this same item's own output revision re-reads once and updates Copy + display (STA-29826).
  currentHostOutput = REVISED_LONG_OUTPUT
  const revisedFirstCall: NativeChatMessage = {
    ...firstCall,
    blocks: [
      firstCall.blocks[0]!,
      {
        type: 'tool-result',
        callId: 'call-0',
        output: 'head… (8192 bytes)',
        fullOutputItemId: 'item-full-0',
        isError: false
      }
    ]
  }
  runMessages[0] = revisedFirstCall
  await act(async () => {
    renderer!.update(
      createElement(MobileNativeChatRowContent, {
        message: revisedFirstCall,
        workRun: [...runMessages],
        rowKey: 'run-live',
        scope: 'live-read-perf',
        turnExpanded: true,
        source: {
          client,
          sessionId: 'sess-1',
          load,
          details: runMessages.map((m) => ({ id: m.id, raw: undefined, state: null }))
        }
      })
    )
  })

  expect(hostItemReadCount).toBe(2)
  const updatedSheet = renderer!.root.findByType(MobileNativeChatToolLineSheet)
  expect(updatedSheet.props.output).toBe(REVISED_LONG_OUTPUT)
  expect(textValues(updatedSheet)).toContain(REVISED_LONG_OUTPUT)
})
