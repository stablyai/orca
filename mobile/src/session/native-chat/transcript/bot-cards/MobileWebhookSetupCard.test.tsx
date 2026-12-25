import { createElement, Fragment, useLayoutEffect } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { MobileWebhookSetupCard } from './MobileWebhookSetupCard'
import { MobileBotCardHostContext, type MobileBotCardHost } from './mobile-bot-card-host'

const { written, foreground } = vi.hoisted(() => {
  const copied: string[] = []
  const listeners: ((state: string) => void)[] = []
  return { written: copied, foreground: listeners }
})
vi.mock('../../../../platform/clipboard/clipboard', () => ({
  useClipboardWriter: () => ({ writeText: async (value: string) => void written.push(value) })
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  AppState: {
    currentState: 'active',
    addEventListener: (_: string, listener: (state: string) => void) => {
      foreground.push(listener)
      return { remove: () => {} }
    }
  },
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
// Motion runs on reanimated, which has no native module here; the card draws what it settles on.
vi.mock('../../../../components/motion/css-transition', () => ({
  cssTransition: () => ({}),
  MotionView: 'View'
}))
vi.mock('../kit/MobileNativeChatMorph', () => ({
  MobileNativeChatMorph: ({ children }: { children: unknown }) => children
}))
vi.mock('../../../../platform/accessibility/use-reduced-motion', () => ({
  useReduceMotion: () => false
}))
// The sheet's own chrome slides; its rows are what the test presses.
vi.mock('../messages/MobileNativeChatEventSheet', () => ({
  MobileNativeChatEventSheet: ({ visible, children }: { visible: boolean; children: unknown }) =>
    visible ? children : null
}))
// The update line reads routes and the host catalog; the card only shows its text.
vi.mock('../../../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: 'Needs a newer Orca on Mac', action: null })
}))
// Every icon as a host element named after it.
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)

const HOOK = 'wh_PhoneCardTest001'
const URL = `https://connector.orca.dev/hooks/${HOOK}/secret-key`

let tree: ReactTestRenderer | null = null
afterEach(() => {
  act(() => tree?.unmount())
  written.length = 0
})

const flush = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

const card = (state: 'pending' | 'live', hookId = HOOK) => ({
  id: 'rpc-card',
  ok: true as const,
  result: { hookId, botId: 'bot-1', state, url: URL, automationName: 'x' }
})
const revealed = { id: 'rpc-key', ok: true as const, result: { url: URL, key: 'secret-key' } }

// Each test its own hook: a copied URL's receipt lasts the session.
function mount(
  hookId: string,
  sibling: ReturnType<typeof createElement> | null = null,
  late = false
) {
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
  const element = createElement(
    MobileBotCardHostContext.Provider,
    { value: host },
    createElement(
      Fragment,
      null,
      createElement(MobileWebhookSetupCard, {
        hookId,
        name: 'Failed payment follow-up',
        fontScale: 1
      }),
      sibling
    )
  )
  // `late` renders outside act, so passive effects run in a later task, as in the app.
  if (late) {
    tree = create(element, {
      createNodeMock: () => null,
      unstable_isConcurrent: true
    } as Parameters<typeof create>[1])
  } else {
    act(() => {
      tree = create(element)
    })
  }
  return client
}

/** A button by the name it is read out by. */
const pill = (name: string) =>
  tree!.root.findAll(
    (node) =>
      (node.props?.accessibilityLabel ?? node.props?.label) === name &&
      typeof node.props?.onPress === 'function'
  )[0]
/** The card's words, whose tap opens the key and the sample call. */
const WORDS = 'Failed payment follow-up is ready. Paste its link into the service that calls it.'
const text = () => JSON.stringify(tree!.toJSON())

it('copies the key-bearing URL from the setup card', async () => {
  const client = mount(HOOK)
  client.requests[0]?.resolve(card('live'))
  await flush()
  expect(pill('Copy link')?.props.disabled).toBe(false)

  act(() => pill('Copy link')!.props.onPress())
  await flush()
  expect(client.requests[1]?.method).toBe('webhooks.reveal')
  client.requests[1]?.resolve(revealed)
  await flush()
  expect(written).toEqual([URL])
})

it('says the key was copied, and a card gone before the host answers copies nothing', async () => {
  const client = mount('wh_PhoneCardTest002')
  client.requests[0]?.resolve(card('live', 'wh_PhoneCardTest002'))
  await flush()
  act(() => pill(WORDS)!.props.onPress())
  const keyCopy = tree!.root.findAll((node) => node.props.title === 'Header key')[0]
  act(() => keyCopy!.props.onPress())
  await flush()
  client.requests[1]?.resolve(revealed)
  await flush()
  expect(written).toEqual(['secret-key'])
  expect(text()).toContain('Key copied')

  written.length = 0
  act(() => pill('Copy link')!.props.onPress())
  await flush()
  act(() => tree?.unmount())
  tree = null
  client.requests[2]?.resolve(revealed)
  await flush()
  expect(written).toEqual([])
})

it('reads a setting-up hook again until it is live, so Copy link turns on by itself', async () => {
  const client = mount('wh_PhoneCardTest003')
  client.requests[0]?.resolve(card('pending', 'wh_PhoneCardTest003'))
  await flush()
  expect(text()).toContain('Getting its link…')
  expect(pill('Copy link')?.props.disabled).toBe(true)

  act(() => foreground.forEach((listener) => listener('active')))
  client.requests[1]?.resolve(card('live', 'wh_PhoneCardTest003'))
  await flush()
  expect(client.requests[1]?.method).toBe('webhooks.card')
  expect(pill('Copy link')?.props.disabled).toBe(false)
})

it('turns Copy link on when the hook cannot be read, with no key panel to open', async () => {
  const client = mount('wh_PhoneCardTest004')
  client.requests[0]?.resolve({
    id: 'rpc-card',
    ok: false,
    error: { code: 'webhook_not_found', message: 'gone' }
  })
  await flush()
  expect(pill('Copy link')?.props.disabled).toBe(false)
  expect(pill(WORDS)).toBeUndefined()
})

const sendRow = () => tree!.root.findAll((node) => node.props?.title === 'Sample call')[0]!

/** Sends a sample call, then replaces the card as a newer save of its hook does. */
async function replaceWhileSending(hookId: string) {
  const first = mount(hookId)
  first.requests[0]?.resolve(card('live', hookId))
  await flush()
  act(() => pill(WORDS)!.props.onPress())
  act(() => sendRow().props.onPress())
  await flush()
  expect(first.requests[1]?.method).toBe('webhooks.sample')
  act(() => tree?.unmount())

  const next = mount(hookId)
  next.requests[0]?.resolve(card('live', hookId))
  await flush()
  act(() => pill(WORDS)!.props.onPress())
  expect(sendRow().props.disabled).toBe(true)
  act(() => sendRow().props.onPress())
  await flush()
  expect(next.requests.map((request) => request.method)).toEqual(['webhooks.card'])
  return { sent: first.requests[1]!, next }
}

it('keeps Send off on the card that replaces one still sending, then says it went out', async () => {
  const { sent } = await replaceWhileSending('wh_PhoneCardTest005')
  sent.resolve({ id: 'rpc-sample', ok: true, result: { callId: 'call-1' } })
  await flush()
  expect(sendRow().props.disabled).toBe(false)
  expect(text()).toContain('Sample call sent')
})

it('turns Send back on for the replacement card when the call it waits for fails', async () => {
  const { sent } = await replaceWhileSending('wh_PhoneCardTest006')
  sent.reject(new Error('Request timed out: webhooks.sample'))
  await flush()
  expect(sendRow().props.disabled).toBe(false)
  expect(text()).not.toContain('Sample call sent')
})

it('waits with the card that sends when another card of the same hook is pressed too', async () => {
  const hookId = 'wh_PhoneCardTest007'
  const first = mount(hookId)
  first.requests[0]?.resolve(card('live', hookId))
  await flush()
  act(() => pill(WORDS)!.props.onPress())
  const firstTree = tree!
  // Mounted before the first one sends, so it has no call to wait for yet.
  const second = mount(hookId)
  second.requests[0]?.resolve(card('live', hookId))
  await flush()
  act(() => pill(WORDS)!.props.onPress())

  act(() =>
    firstTree.root.findAll((node) => node.props?.title === 'Sample call')[0]!.props.onPress()
  )
  act(() => sendRow().props.onPress())
  await flush()
  expect(first.requests[1]?.method).toBe('webhooks.sample')
  expect(second.requests.map((request) => request.method)).toEqual(['webhooks.card'])
  expect(sendRow().props.disabled).toBe(true)

  first.requests[1]!.resolve({ id: 'rpc-sample', ok: true, result: { callId: 'call-1' } })
  await flush()
  expect(sendRow().props.disabled).toBe(false)
  expect(text()).toContain('Sample call sent')
  act(() => firstTree.unmount())
})

it('keeps the answer that lands between the replacement card’s first render and its effect', async () => {
  const hookId = 'wh_PhoneCardTest008'
  const first = mount(hookId)
  first.requests[0]?.resolve(card('live', hookId))
  await flush()
  act(() => pill(WORDS)!.props.onPress())
  act(() => sendRow().props.onPress())
  await flush()
  act(() => tree?.unmount())

  // A layout effect runs after the render and before the passive effect that looks for the sample.
  function AnswerBeforeEffects(): null {
    useLayoutEffect(() => {
      first.requests[1]!.resolve({ id: 'rpc-sample', ok: true, result: { callId: 'call-1' } })
    }, [])
    return null
  }
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previous = env.IS_REACT_ACT_ENVIRONMENT
  env.IS_REACT_ACT_ENVIRONMENT = false
  let next: ReturnType<typeof createFakeRpcClient>
  try {
    next = mount(hookId, createElement(AnswerBeforeEffects), true)
    await vi.waitFor(() => expect(next.requests[0]?.method).toBe('webhooks.card'))
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = previous
  }
  next.requests[0]?.resolve(card('live', hookId))
  await flush()
  // The card says the outcome with its closed sheet, and its words open the rows.
  expect(text()).toContain('Sample call sent')
  const words = tree!.root.findAll(
    (node) =>
      String(node.props?.accessibilityLabel).startsWith('Failed payment follow-up') &&
      typeof node.props?.onPress === 'function'
  )[0]
  act(() => words!.props.onPress())
  expect(sendRow().props.disabled).toBe(false)
})

it('copies the link and the key while the replacement card waits for a sample', async () => {
  const hookId = 'wh_PhoneCardTest009'
  const { sent } = await replaceWhileSending(hookId)
  act(() => tree?.unmount())
  // Its sheet stays closed, where a card that is copying shows it on Copy link.
  const next = mount(hookId)
  next.requests[0]?.resolve(card('live', hookId))
  await flush()
  expect(pill('Copy link')?.props.pending).toBeFalsy()
  expect(pill('Copy link')?.props.disabled).toBeFalsy()

  act(() => pill('Copy link')!.props.onPress())
  await flush()
  expect(next.requests[1]?.method).toBe('webhooks.reveal')
  // The sample is answered while the link is still on its way.
  sent.resolve({ id: 'rpc-sample', ok: true, result: { callId: 'call-1' } })
  await flush()
  next.requests[1]?.resolve(revealed)
  await flush()
  expect(written).toEqual([URL])
  expect(text()).toContain('Sample call sent')

  act(() =>
    tree!.root
      .findAll(
        (node) =>
          String(node.props?.accessibilityLabel).startsWith('Failed payment follow-up') &&
          typeof node.props?.onPress === 'function'
      )[0]!
      .props.onPress()
  )
  expect(tree!.root.findAll((node) => node.props?.title === 'Header key')[0]!.props.disabled).toBe(
    false
  )
})

const tooOld = {
  id: 'rpc-old',
  ok: false as const,
  error: { code: 'method_not_found', message: '' }
}

/** A sample call and a key copy both waiting for the host, from one card. */
async function sendThenCopyKey(hookId: string) {
  const client = mount(hookId)
  client.requests[0]?.resolve(card('live', hookId))
  await flush()
  act(() => pill(WORDS)!.props.onPress())
  act(() => sendRow().props.onPress())
  await flush()
  act(() => tree!.root.findAll((node) => node.props?.title === 'Header key')[0]!.props.onPress())
  await flush()
  return { sample: client.requests[1]!, key: client.requests[2]! }
}

it('keeps a refused sample said when the key copy lands after it', async () => {
  const { sample, key } = await sendThenCopyKey('wh_PhoneCardTest010')
  sample.resolve(tooOld)
  await flush()
  key.resolve(revealed)
  await flush()
  expect(written).toEqual(['secret-key'])
  expect(text()).toContain('Needs a newer Orca on Mac')
})

it('keeps a refused copy said when the sample is answered after it', async () => {
  const { sample, key } = await sendThenCopyKey('wh_PhoneCardTest011')
  key.resolve(tooOld)
  await flush()
  sample.resolve({ id: 'rpc-sample', ok: true, result: { callId: 'call-1' } })
  await flush()
  expect(text()).toContain('Needs a newer Orca on Mac')
})
