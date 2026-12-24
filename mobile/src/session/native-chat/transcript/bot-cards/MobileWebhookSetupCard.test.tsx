import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { MobileWebhookSetupCard } from './MobileWebhookSetupCard'
import { MobileBotCardHostContext, type MobileBotCardHost } from './mobile-bot-card-host'
import { resolveMobileWebhookRemoteTarget } from './use-mobile-webhook-target'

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
function mount(hookId: string) {
  const client = createFakeRpcClient()
  const host: MobileBotCardHost = {
    client,
    pairedHostClient: client,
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
        createElement(MobileWebhookSetupCard, {
          hookId,
          name: 'Failed payment follow-up',
          fontScale: 1
        })
      )
    )
  })
  return client
}

const pill = (label: string) =>
  tree!.root.findAll(
    (node) => node.props.label === label && typeof node.props.onPress === 'function'
  )[0]
const text = () => JSON.stringify(tree!.toJSON())

it('copies the key-bearing URL from the setup card and keeps a receipt', async () => {
  const client = mount(HOOK)
  client.requests[0]?.resolve(card('live'))
  await flush()
  expect(pill('Copy URL')?.props.disabled).toBe(false)

  act(() => pill('Copy URL')!.props.onPress())
  await flush()
  expect(client.requests[1]?.method).toBe('webhooks.reveal')
  client.requests[1]?.resolve(revealed)
  await flush()
  expect(written).toEqual([URL])
  expect(text()).toContain('✓ URL copied')
})

it('says the key was copied, and a card gone before the host answers copies nothing', async () => {
  const client = mount('wh_PhoneCardTest002')
  client.requests[0]?.resolve(card('live', 'wh_PhoneCardTest002'))
  await flush()
  act(() => pill('Key and signing secret')!.props.onPress())
  const keyCopy = tree!.root.findAll(
    (node) => node.props.children === 'Copy' && typeof node.props.onPress === 'function'
  )[0]
  act(() => keyCopy!.props.onPress())
  await flush()
  client.requests[1]?.resolve(revealed)
  await flush()
  expect(written).toEqual(['secret-key'])
  expect(text()).toContain('Key copied')

  written.length = 0
  act(() => pill('Copy URL')!.props.onPress())
  await flush()
  act(() => tree?.unmount())
  tree = null
  client.requests[2]?.resolve(revealed)
  await flush()
  expect(written).toEqual([])
})

it('reads a setting-up hook again until it is live, so Copy URL turns on by itself', async () => {
  const client = mount('wh_PhoneCardTest003')
  client.requests[0]?.resolve(card('pending', 'wh_PhoneCardTest003'))
  await flush()
  expect(pill('Getting the URL…')?.props.disabled).toBe(true)

  act(() => foreground.forEach((listener) => listener('active')))
  client.requests[1]?.resolve(card('live', 'wh_PhoneCardTest003'))
  await flush()
  expect(client.requests[1]?.method).toBe('webhooks.card')
  expect(pill('Copy URL')?.props.disabled).toBe(false)
})

it('turns Copy URL on when the hook cannot be read, with no key panel to open', async () => {
  const client = mount('wh_PhoneCardTest004')
  client.requests[0]?.resolve({
    id: 'rpc-card',
    ok: false,
    error: { code: 'webhook_not_found', message: 'gone' }
  })
  await flush()
  expect(pill('Copy URL')?.props.disabled).toBe(false)
  expect(pill('Key and signing secret')).toBeUndefined()
})

it('resolves remote webhook targets to the relayed server client or marks offline cleanly', () => {
  const pairedHostClient = createFakeRpcClient()
  const disconnected = createFakeRpcClient({ getState: () => 'disconnected' })
  const ready = resolveMobileWebhookRemoteTarget({
    remoteHost: {
      environmentId: 'env-orca-ha',
      installationId: 'inst-orca-ha',
      label: 'orca-ha',
      botName: 'Alert Triage'
    },
    pairedHostId: 'mac-studio',
    pairedHostClient,
    hostCapabilities: [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
    directPairings: new Map([
      ['mac-studio', { installationId: 'inst-mac-studio' }],
      ['orca-ha', { installationId: 'inst-orca-ha' }]
    ]),
    directClients: [{ hostId: 'orca-ha', client: disconnected }],
    relayHosts: [
      {
        hostId: 'runtime:env-orca-ha',
        label: 'orca-ha',
        health: 'available',
        relay: 'ready',
        installationId: 'inst-orca-ha'
      }
    ],
    chatBotName: 'Studio Bot'
  })
  expect(ready.offline).toBe(false)
  expect(ready.client).not.toBeNull()
  expect(ready.client).not.toBe(disconnected)
  expect(ready.botName).toBe('Alert Triage')

  const unavailable = resolveMobileWebhookRemoteTarget({
    remoteHost: {
      environmentId: 'env-orca-ha',
      installationId: 'inst-orca-ha',
      label: 'orca-ha',
      botName: 'Alert Triage'
    },
    pairedHostId: 'mac-studio',
    pairedHostClient,
    hostCapabilities: [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY],
    directPairings: new Map([['mac-studio', { installationId: 'inst-mac-studio' }]]),
    relayHosts: [
      {
        hostId: 'runtime:env-orca-ha',
        label: 'orca-ha',
        health: 'disconnected',
        relay: 'unavailable',
        installationId: 'inst-orca-ha'
      }
    ],
    chatBotName: 'Studio Bot'
  })
  expect(unavailable.offline).toBe(true)
  expect(unavailable.client).toBeNull()
  expect(unavailable.botName).toBe('Alert Triage')
})
