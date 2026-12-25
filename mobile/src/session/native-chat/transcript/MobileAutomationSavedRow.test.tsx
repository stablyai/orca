import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotAutomationFacts } from '../../../../../src/shared/bots/bot-automation-rows'
import { webhookRuleId } from '../../../../../src/shared/connector-webhook-contract'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatSavedAutomationDrawsWebhookCard } from '../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { MobileAutomationSavedMessage } from './MobileAutomationSavedRow'
import { MobileBotCardHostContext, type MobileBotCardHost } from './bot-cards/mobile-bot-card-host'

vi.mock('../../../platform/clipboard/clipboard', () => ({
  useClipboardWriter: () => ({ writeText: async () => {} })
}))
vi.mock('../../../platform/haptics/haptics', () => ({ triggerError: () => {} }))
vi.mock('../../../platform/external-links/external-link', () => ({ openExternalLink: () => {} }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView', createAnimatedComponent: (c: unknown) => c },
  useSharedValue: (v: unknown) => ({ value: v }),
  useAnimatedStyle: () => ({}),
  withTiming: (v: unknown) => v,
  withRepeat: (v: unknown) => v,
  cancelAnimation: () => {},
  Easing: { linear: (v: number) => v, bezier: () => (v: number) => v }
}))
vi.mock('react-native-gesture-handler', () => {
  const chain = (): unknown => {
    const proxy: unknown = new Proxy({}, { get: () => () => proxy })
    return proxy
  }
  return {
    Gesture: new Proxy({}, { get: () => chain }),
    GestureDetector: ({ children }: { children?: unknown }) => children
  }
})
vi.mock('./MobileAutomationRunInstructions', () => ({
  MobileAutomationRunInstructions: () => null
}))
vi.mock('../../../components/code-presentation/MobileSourceCopyButton', () => ({
  MobileSourceCopyButton: () => null
}))
vi.mock('./messages/MobileNativeChatEventSheet', () => ({ MobileNativeChatEventSheet: () => null }))
vi.mock('react-native-svg', () => ({
  default: 'Svg',
  Svg: 'Svg',
  Circle: 'Circle',
  Path: 'Path',
  Rect: 'Rect',
  G: 'G'
}))
vi.mock('react-native', () => ({
  findNodeHandle: () => null,
  TurboModuleRegistry: () => null,
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  AppState: {
    currentState: 'active',
    addEventListener: () => ({ remove: () => {} })
  },
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
// Motion runs on reanimated, which the mock above doesn't carry; the card draws what it settles on.
vi.mock('../../../components/motion/css-transition', () => ({
  cssTransition: () => ({}),
  MotionView: 'View'
}))
vi.mock('./kit/MobileNativeChatMorph', () => ({
  MobileNativeChatMorph: ({ children }: { children: unknown }) => children
}))
vi.mock('../../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => false
}))
// The update line reads routes and the host catalog; the card only shows its text.
vi.mock('../../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: 'Needs a newer Orca on Mac', action: null })
}))
// Every icon as a host element named after it.
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)

const HOOK = 'wh_PhoneSavedRow001'

const PLAIN: BotAutomationFacts = {
  id: 'auto-1',
  name: 'Failed payment follow-up',
  enabled: true,
  nextRunAt: 0,
  updatedAt: 0,
  dtstart: 0,
  rrule: '',
  workspaceId: null
}
const HOOKED: BotAutomationFacts = {
  ...PLAIN,
  on: [{ id: webhookRuleId(HOOK), source: 'webhook', event: 'call' }]
}

const saved = (automation: BotAutomationFacts): NativeChatMessage => ({
  id: `saved-${automation.id}`,
  role: 'system',
  source: 'transcript',
  timestamp: 1,
  blocks: [],
  automationSaved: { change: 'created', automation }
})

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  tree = null
})

const flush = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

function draw(message: NativeChatMessage) {
  const client = createFakeRpcClient()
  const host: MobileBotCardHost = {
    client,
    hostKey: 'h',
    pairedHostId: 'p',
    hostLabel: 'Mac',
    openBotChat: () => {},
    openBotHome: () => {},
    editOffer: () => {}
  }
  act(() => {
    tree = create(
      createElement(
        MobileBotCardHostContext.Provider,
        { value: host },
        createElement(MobileAutomationSavedMessage, { message, fontScale: 1 })
      )
    )
  })
  return client
}

const pill = (label: string) =>
  tree!.root.findAll(
    (node) =>
      (node.props.accessibilityLabel ?? node.props.label) === label &&
      typeof node.props.onPress === 'function'
  )[0]
const savedRow = () => tree!.root.findAll((node) => node.props.testID === 'automation-row')[0]

it('draws the webhook setup card exactly where the shared rule says a saved row is a card', async () => {
  const card = saved(HOOKED)
  expect(nativeChatSavedAutomationDrawsWebhookCard(card.automationSaved)).toBe(true)
  const client = draw(card)
  client.requests[0]?.resolve({
    id: 'rpc-card',
    ok: true,
    result: { hookId: HOOK, botId: 'bot-1', state: 'live', url: 'u', automationName: 'x' }
  })
  await flush()
  expect(client.requests[0]?.method).toBe('webhooks.card')
  expect(pill('Copy link')).toBeDefined()
  expect(savedRow()).toBeUndefined()
})

it('keeps a saved row with no webhook, and a wait a hook can end, as rows with no card', async () => {
  for (const automation of [PLAIN, { ...HOOKED, once: {} }]) {
    const message = saved(automation)
    expect(nativeChatSavedAutomationDrawsWebhookCard(message.automationSaved)).toBe(false)
    draw(message)
    await flush()
    expect(savedRow()).toBeDefined()
    expect(pill('Copy link')).toBeUndefined()
    act(() => tree?.unmount())
    tree = null
  }
})

it('draws a replaced webhook card as its saved row, with no card', async () => {
  const message = saved(HOOKED)
  message.automationSaved!.webhookSuperseded = true
  const client = draw(message)
  await flush()
  expect(savedRow()).toBeDefined()
  expect(pill('Copy link')).toBeUndefined()
  expect(client.requests).toHaveLength(0)
})
