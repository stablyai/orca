import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { translate } from '../../i18n/mobile-i18n'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { MobileSlackPostAsPage } from './MobileSlackPostAsPage'

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  Image: 'Image',
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  Text: 'Text',
  View: 'View',
  findNodeHandle: () => null,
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
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => translate
}))
vi.mock('../../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('../../components/nav-bar/PullDownMenu', () => ({ PullDownMenu: () => null }))
// The design-system primitives take className through react-native-css; here they are the host stand-ins.
vi.mock('../../ui/primitives', async () => {
  const rn = await import('react-native')
  return {
    View: rn.View,
    Text: rn.Text,
    Pressable: rn.Pressable,
    ScrollView: rn.ScrollView,
    ActivityIndicator: rn.ActivityIndicator,
    MotionSurface: rn.View,
    cn: (...parts: unknown[]) => parts.filter(Boolean).join(' ')
  }
})
vi.mock('../../components/nav-bar/SheetHeader', () => ({
  SheetHeader: ({ title, subtitle }: { title: string; subtitle?: string }) =>
    createElement('Text', null, title, subtitle)
}))
vi.mock('../../platform/external-links/external-link', () => ({ openExternalLink: () => {} }))
vi.mock('./MobileConnectorAccountParts', () => ({ useFollowHost: () => {} }))

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
})

it('shows the sanitized Slack refusal reason in the toast when Post as fails', async () => {
  const client = createFakeRpcClient({ getLastConnectedAt: () => 1, getGeneration: () => 1 })
  const showToast = vi.fn()

  await act(async () => {
    renderer = create(
      createElement(MobileSlackPostAsPage, {
        client,
        botId: 'agent-1',
        installed: {
          state: 'installed',
          teamId: 'T1',
          appId: 'A1',
          botUserId: 'UB',
          installerUserId: 'U1',
          postAs: 'person',
          postAsPending: 'computer'
        },
        hostName: 'build-box',
        online: true,
        banner: null,
        showToast,
        refresh: async () => {},
        onBack: () => {}
      })
    )
  })

  const approveRow = renderer!.root.findAll(
    (node) => typeof node.props.onPress === 'function' && node.props.title === 'Approve in Slack'
  )[0]
  expect(approveRow).toBeDefined()

  let pending: Promise<unknown> = Promise.resolve()
  await act(async () => {
    pending = Promise.resolve(approveRow!.props.onPress())
  })
  const request = client.requests.find((entry) => entry.method === 'bots.slack.setPostAs')
  expect(request).toBeDefined()

  await act(async () => {
    request!.resolve({
      id: 'rpc-1',
      ok: true,
      result: {
        ok: false,
        error: 'slack_refused',
        detail: 'invalid_manifest: bad token xoxe.xoxp-1-AbC123-def'
      }
    })
    await pending
  })

  expect(showToast).toHaveBeenCalledWith(
    'Slack refused to set up the app: invalid_manifest: bad token [token]',
    2400
  )
})
