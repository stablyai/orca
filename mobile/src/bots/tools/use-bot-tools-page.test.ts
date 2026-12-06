import { createElement } from 'react'
import {
  act,
  create,
  type ReactTestRenderer,
  type ReactTestRendererJSON
} from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { OwnToolSchema, type PhoneOwnTool } from './bot-tool-operations'
import { MobileBotToolPage } from './MobileBotToolPage'
import { ToolRow } from './MobileBotToolsPage'
import { useBotToolsPage } from './use-bot-tools-page'

vi.mock('react-native', () => {
  const React = require('react')
  const Pressable = ({ children, ...props }: { children?: unknown; [key: string]: unknown }) =>
    React.createElement(
      'Pressable',
      props,
      typeof children === 'function' ? children({ pressed: false }) : children
    )
  return {
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(false),
      addEventListener: () => ({ remove: () => {} })
    },
    ActivityIndicator: 'ActivityIndicator',
    Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove() {} }) },
    AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
    Linking: { openURL: () => Promise.resolve() },
    Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
    Pressable,
    ScrollView: 'ScrollView',
    StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
    Text: 'Text',
    TextInput: 'TextInput',
    View: 'View',
    useColorScheme: () => 'dark'
  }
})

vi.mock('react-native-css/components/ActivityIndicator', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ActivityIndicator: reactNative.ActivityIndicator ?? 'ActivityIndicator' }
})
vi.mock('react-native-css/components/Image', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Image: reactNative.Image ?? 'Image' }
})
vi.mock('react-native-css/components/KeyboardAvoidingView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { KeyboardAvoidingView: reactNative.KeyboardAvoidingView ?? 'KeyboardAvoidingView' }
})
vi.mock('react-native-css/components/Pressable', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Pressable: reactNative.Pressable ?? 'Pressable' }
})
vi.mock('react-native-css/components/ScrollView', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { ScrollView: reactNative.ScrollView ?? 'ScrollView' }
})
vi.mock('react-native-css/components/Text', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { Text: reactNative.Text ?? 'Text' }
})
vi.mock('react-native-css/components/TextInput', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { TextInput: reactNative.TextInput ?? 'TextInput' }
})
vi.mock('react-native-css/components/View', async () => {
  const reactNative: Record<string, unknown> = { ...(await import('react-native')) }
  return { View: reactNative.View ?? 'View' }
})
vi.mock('react-native-css', () => ({ styled: (component: unknown) => component }))
vi.mock('../../components/motion/css-transition', () => ({
  MotionView: 'MotionView',
  cssTransition: () => ({})
}))

vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}))
vi.mock('expo-localization', () => ({ getLocales: () => [], useLocales: () => [] }))
const fallbackT = (_key: string, fallback: string) => fallback
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => fallbackT,
  useMobileUiLocale: () => 'en'
}))
vi.mock('../../platform/clipboard/clipboard', () => ({
  useClipboardWriter: () => ({ writeText: () => Promise.resolve() })
}))
vi.mock('../../navigation/use-back-claim', () => ({ useBackClaim: () => {} }))
vi.mock('./MobileBotAddToolPage', () => ({ MobileBotAddToolPage: () => null }))
vi.mock('./MobileBotEditToolPage', () => ({ MobileBotEditToolPage: () => null }))
vi.mock('./MobileBotToolSignInPage', () => ({ MobileBotToolSignInPage: () => null }))
vi.mock('./MobileBotHostMcpServersRow', () => ({ MobileBotHostMcpServersRow: () => null }))
vi.mock('../MobileBotSettingsOffline', () => ({ MobileBotSettingsOffline: () => null }))
vi.mock('../../host-screen/workspace-options/workspace-option-rows', () => ({
  DrillRow: () => null
}))
vi.mock('../../components/sheets/ConfirmModal', () => ({ ConfirmContent: () => null }))
vi.mock('../../components/bottom-drawer/BottomDrawer', () => ({
  PushLevels: ({ children }: { children: unknown }) => children
}))
vi.mock('../../host-update-notice/HostUpdateNotice', () => ({ HostUpdateNotice: () => null }))

vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  ExternalLink: 'ExternalLink',
  Plus: 'Plus',
  Trash2: 'Trash2',
  Wrench: 'Wrench',
  X: 'X'
}))

type Page = ReturnType<typeof useBotToolsPage>

// A command tool: Connectors' 'apps' scope never checks one, so only list reads go out.
const tool = (name: string) => ({ name, detail: `npx ${name}`, remote: false })

describe('useBotToolsPage reread', () => {
  let renderer: ReactTestRenderer | null = null
  let page: Page | null = null

  function Harness({ client }: { client: FakeRpcClient }) {
    page = useBotToolsPage(client, 'bot-1', 'apps')
    return null
  }

  async function answerList(client: FakeRpcClient, index: number, names: string[]) {
    await act(async () => {
      client.requests[index]?.resolve({
        id: `rpc-${index}`,
        ok: true,
        result: { own: names.map(tool), inherited: [] },
        _meta: { runtimeId: 'runtime-1' }
      })
    })
  }

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    page = null
  })

  it('settles a replaced read only once the read that replaced it has landed', async () => {
    const client = createFakeRpcClient()
    await act(async () => {
      renderer = create(createElement(Harness, { client }))
    })
    await answerList(client, 0, ['old-name'])

    // A save rereads, and a route refresh replaces that read before it answers.
    let saveRereadSettled = false
    await act(async () => {
      void page!.reread(true).then(() => {
        saveRereadSettled = true
      })
      void page!.reread()
    })
    expect(client.requests.map((request) => request.method)).toEqual([
      'bots.tools.list',
      'bots.tools.list',
      'bots.tools.list'
    ])

    await answerList(client, 1, ['new-name'])
    expect(saveRereadSettled).toBe(false)

    await answerList(client, 2, ['new-name'])
    expect(saveRereadSettled).toBe(true)
    expect(page!.tools?.own.map((entry) => entry.name)).toEqual(['new-name'])
  })

  it('parses keyMissing tools, skips the apps problems check for them, and shows Saved key is missing without Check again', async () => {
    const parsed: PhoneOwnTool = OwnToolSchema.parse({
      name: 'acme',
      detail: 'https://mcp.acme.example/mcp',
      remote: false,
      keyMissing: true
    })
    expect(parsed.keyMissing).toBe(true)

    const client = createFakeRpcClient()
    await act(async () => {
      renderer = create(createElement(Harness, { client }))
    })
    await act(async () => {
      client.requests[0]?.resolve({
        id: 'rpc-0',
        ok: true,
        result: { own: [parsed], inherited: [] },
        _meta: { runtimeId: 'runtime-1' }
      })
    })
    expect(client.requests.map((request) => request.method)).toEqual(['bots.tools.list'])
    expect(page!.tools?.own[0]?.keyMissing).toBe(true)

    const problem = { kind: 'failed' as const, detail: 'missing key detail' }
    const textsOf = (
      node: ReactTestRendererJSON | ReactTestRendererJSON[] | string | null
    ): string[] => {
      if (node === null) {
        return []
      }
      if (typeof node === 'string') {
        return [node]
      }
      if (Array.isArray(node)) {
        return node.flatMap(textsOf)
      }
      return (node.children ?? []).flatMap(textsOf)
    }

    let rowTree: ReactTestRenderer | null = null
    let pageTree: ReactTestRenderer | null = null
    try {
      await act(async () => {
        rowTree = create(
          createElement(ToolRow, {
            tool: parsed,
            problem,
            hostName: 'Mac',
            disabled: false,
            onOpen: () => {}
          })
        )
        pageTree = create(
          createElement(MobileBotToolPage, {
            client: null,
            bot: { id: 'bot-1', name: 'Helper', agent: 'claude' },
            tool: parsed,
            problem,
            checking: false,
            signInFirst: false,
            hostName: 'Mac',
            online: true,
            banner: null,
            onBack: () => {},
            onChanged: () => {},
            onCheckAgain: () => {},
            onEdit: () => {},
            showToast: () => {}
          })
        )
      })
      const rowTexts = textsOf(rowTree!.toJSON())
      expect(rowTexts).toContain('Saved key is missing')
      expect(rowTexts).not.toContain('Won’t start')

      const pageTexts = textsOf(pageTree!.toJSON())
      expect(pageTexts).toContain('Saved key is missing')
      expect(pageTexts).not.toContain('Won’t start')
      expect(pageTexts).not.toContain('Check again')
      expect(pageTexts).toContain('Edit')
    } finally {
      act(() => {
        rowTree?.unmount()
        pageTree?.unmount()
      })
    }
  })
})
