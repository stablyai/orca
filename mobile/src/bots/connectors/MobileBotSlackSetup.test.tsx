import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { ConnectorBotSlackStateResponse } from '../../../../src/shared/connector-bot-slack-contract'
import { translate } from '../../i18n/mobile-i18n'
import { MobileBotSlackSetup } from './MobileBotSlackSetup'
import type { PhoneSlackView } from './use-phone-bot-slack'

vi.mock('react-native', () => ({
  AccessibilityInfo: {
    isReduceMotionEnabled: async () => false,
    addEventListener: () => ({ remove() {} })
  },
  ActivityIndicator: 'ActivityIndicator',
  Image: 'Image',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
  findNodeHandle: () => null,
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (x: unknown) => x, hairlineWidth: 1 },
  useColorScheme: () => 'light',
  Appearance: { getColorScheme: () => 'light', addChangeListener: () => ({ remove() {} }) }
}))
vi.mock('react-native-gesture-handler', () => ({ ScrollView: 'ScrollView' }))
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' },
  Easing: { bezier: () => (t: number) => t },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value
}))
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}))
vi.mock(
  'lucide-react-native',
  () => new Proxy({}, { get: (_, name) => String(name), has: () => true })
)
vi.mock('../../i18n/use-mobile-translation', () => ({ useMobileTranslation: () => translate }))
vi.mock('../../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('../tools/MobileBotToolSignInPage', () => ({ StepNumber: () => null }))
vi.mock('../../platform/clipboard/clipboard', () => ({ useClipboardReader: () => null }))
vi.mock('../../platform/external-links/external-link', () => ({ openExternalLink: () => {} }))

let renderer: ReactTestRenderer | null = null
afterEach(() => act(() => renderer?.unmount()))

const waiting = { state: 'created', teamId: 'T1', appId: 'A1' } as const
const connected = {
  state: 'installed',
  teamId: 'T2',
  appId: 'A2',
  botUserId: 'UB',
  installerUserId: 'U1'
} as const

it.each<[string, ConnectorBotSlackStateResponse]>([
  ['Connect Slack', { ...waiting, teams: [waiting] }],
  ['Connect another Slack workspace', { ...waiting, teams: [waiting, connected] }]
])('titles the setup "%s" by the workspaces really connected', async (title, slack) => {
  const view: PhoneSlackView = { status: 'ready', slack }
  await act(async () => {
    renderer = create(
      createElement(MobileBotSlackSetup, {
        client: null,
        botId: 'scout',
        botName: 'Scout',
        teamId: undefined,
        inSlack: true,
        knownTeams: ['T3'],
        hostBots: [],
        slack: { view, refresh: async () => view },
        hostName: 'build-box',
        online: true,
        banner: null,
        showToast: () => {},
        onClose: () => {},
        onInstalled: () => {}
      })
    )
  })
  const headings = renderer!.root
    .findAll((node) => String(node.type) === 'Text')
    .map((node) => node.props.children)
  expect(headings.find((text) => /^Connect (Slack|another)/.test(String(text)))).toBe(title)
})
