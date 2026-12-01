import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotCreateOffer } from '../../../../../../src/shared/bots/bot-proposal'
import { publishHostBots } from '../../../../bots/host-bot-store'
import type { PhoneBot } from '../../../../bots/host-bots-operations'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { MobileBotCreateOfferCard } from './MobileBotCreateOfferCard'
import { MobileBotCardHostContext, type MobileBotCardHost } from './mobile-bot-card-host'

vi.mock('react-native', () => ({
  Image: 'Image',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  findNodeHandle: () => null,
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('react-native-gesture-handler', () => ({ ScrollView: 'ScrollView' }))
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' },
  Easing: { bezier: () => (t: number) => t },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value
}))
vi.mock('../../../../bots/MobileBotAvatar', () => ({ MobileBotAvatar: () => null }))
vi.mock('../../../../components/icons/MobileAgentIcon', () => ({ MobileAgentIcon: () => null }))
vi.mock('../../../../host-update-notice/HostUpdateNotice', () => ({
  HostUpdateNotice: () => null,
  useHostUpdateToast: () => ({ message: null, action: null })
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../../../../worktree/execution-hosts/use-route-capability', () => ({
  useRouteCapability: () => true
}))

const HOST_KEY = 'host-create-offer-test'

function makeBot(id: string, name: string, overrides: Partial<PhoneBot> = {}): PhoneBot {
  return {
    id,
    name,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: 'chat-1',
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

const offer: BotCreateOffer = {
  botId: 'atlas',
  offerId: 'offer-cutter',
  offeredAt: 1000,
  proposal: {
    name: 'Cutter',
    purpose: 'Tracks release blockers.'
  }
}

let tree: ReactTestRenderer | null = null

afterEach(() => {
  act(() => tree?.unmount())
  tree = null
  publishHostBots(HOST_KEY, { bots: [], hideBotCreated: false })
})

function mount(bots: PhoneBot[]) {
  publishHostBots(HOST_KEY, { bots, hideBotCreated: false })
  const client = createFakeRpcClient()
  const host: MobileBotCardHost = {
    client,
    hostKey: HOST_KEY,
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
        createElement(MobileBotCreateOfferCard, {
          offer,
          cardId: 'bot-create-offer:offer-cutter',
          fallback: 'fallback',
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

describe('MobileBotCreateOfferCard', () => {
  it('offers Edit and Create bot with no Not now pill, even with legacy dismissed offerAnswers', () => {
    const client = mount([
      makeBot('atlas', 'Atlas', {
        offerAnswers: [{ cardId: 'bot-create-offer:offer-cutter', dismissed: true }]
      })
    ])

    expect(pill('Edit')).toBeTruthy()
    expect(pill('Create bot')).toBeTruthy()
    expect(pill('Not now')).toBeUndefined()

    act(() => pill('Create bot')!.props.onPress())
    expect(client.requests.map((request) => request.method)).toEqual(['bots.create'])
  })

  it('offers Rename with no Not now pill when the proposed name is already taken', () => {
    mount([makeBot('atlas', 'Atlas'), makeBot('cutter', 'Cutter')])

    expect(pill('Rename')).toBeTruthy()
    expect(pill('Edit')).toBeUndefined()
    expect(pill('Create bot')).toBeUndefined()
    expect(pill('Not now')).toBeUndefined()
  })
})
