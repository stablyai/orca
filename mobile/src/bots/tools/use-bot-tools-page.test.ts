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
import { useBotToolsPage, useSharedBotTools } from './use-bot-tools-page'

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

describe('useBotToolsPage Connectors check', () => {
  let renderer: ReactTestRenderer | null = null
  let page: Page | null = null

  function Harness({ client }: { client: FakeRpcClient }) {
    page = useBotToolsPage(client, 'bot-1', 'apps')
    return null
  }

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    page = null
  })

  it('checks a list of only apps Orca signed in to, and shows what the check found', async () => {
    const client = createFakeRpcClient()
    await act(async () => {
      renderer = create(createElement(Harness, { client }))
    })
    const signedIn = {
      name: 'notion',
      detail: 'https://mcp.notion.com/mcp',
      remote: false,
      signIn: { state: 'signed-in' }
    }
    await act(async () => {
      client.requests[0]?.resolve({
        id: 'rpc-0',
        ok: true,
        result: { own: [signedIn], inherited: [] },
        _meta: { runtimeId: 'runtime-1' }
      })
    })
    expect(client.requests.map((request) => request.method)).toEqual([
      'bots.tools.list',
      'bots.tools.problems'
    ])
    const failed = { kind: 'failed', detail: 'Your Codex already has a tool named notion' }
    await act(async () => {
      client.requests[1]?.resolve({
        id: 'rpc-1',
        ok: true,
        result: { problems: { notion: failed } },
        _meta: { runtimeId: 'runtime-1' }
      })
    })
    expect(page!.problems).toEqual({ notion: failed })
    // The sign-in itself stays as it is.
    expect(page!.tools?.own[0]).toMatchObject({ signIn: { state: 'signed-in' } })
  })
})

describe('useBotToolsPage settings binding', () => {
  let renderer: ReactTestRenderer | null = null
  let page: Page | null = null
  const linear = { name: 'linear', detail: 'https://mcp.linear.app/mcp', remote: true }
  const signedIn = {
    name: 'notion',
    detail: 'https://mcp.notion.com/mcp',
    remote: false,
    signIn: { state: 'signed-in' }
  }
  const failed = { linear: { kind: 'failed', detail: 'down' } }

  function Harness({ client, reads }: { client: FakeRpcClient; reads: number }) {
    page = useBotToolsPage(client, 'bot-1', 'all', reads)
    return null
  }

  const calls = (client: FakeRpcClient, method: string) =>
    client.requests.filter((request) => request.method === method)
  const paramsOf = (request: FakeRpcClient['requests'][number] | undefined) => {
    const params = request?.args[1]
    return typeof params === 'object' && params !== null
      ? Object.fromEntries(Object.entries(params))
      : undefined
  }

  async function reply(request: FakeRpcClient['requests'][number] | undefined, result: unknown) {
    await act(async () => {
      request?.resolve({ id: 'rpc', ok: true, result, _meta: { runtimeId: 'runtime-1' } })
    })
  }

  async function mount(client: FakeRpcClient, reads = 0) {
    await act(async () => {
      if (renderer) {
        renderer.update(createElement(Harness, { client, reads }))
      } else {
        renderer = create(createElement(Harness, { client, reads }))
      }
    })
  }

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    page = null
  })

  it('names its own request, and cancels only that one', async () => {
    const client = createFakeRpcClient()
    await mount(client)
    await reply(calls(client, 'bots.tools.list')[0], {
      own: [linear],
      inherited: [],
      checkBasis: 'a'
    })
    const requestId = paramsOf(calls(client, 'bots.tools.problems')[0])?.requestId
    expect(requestId).toEqual(expect.any(String))
    act(() => renderer?.unmount())
    renderer = null
    expect(paramsOf(calls(client, 'bots.tools.cancelProblems')[0])).toEqual({
      botId: 'bot-1',
      requestId
    })
  })

  it('drops a held reply across a settings change and shows the check under the new ones', async () => {
    const client = createFakeRpcClient()
    await mount(client)
    await reply(calls(client, 'bots.tools.list')[0], {
      own: [linear],
      inherited: [],
      checkBasis: 'a'
    })
    const held = calls(client, 'bots.tools.problems')[0]
    // The route's next read: the tools now name other Arguments.
    await mount(client, 1)
    await reply(calls(client, 'bots.tools.list')[1], {
      own: [linear],
      inherited: [],
      checkBasis: 'b'
    })
    expect(calls(client, 'bots.tools.problems')).toHaveLength(2)
    await reply(held, { problems: failed, checkBasis: 'a' })
    expect(page!.problems).toBeNull()
    await reply(calls(client, 'bots.tools.problems')[1], { problems: {}, checkBasis: 'b' })
    expect(page!.problems).toEqual({})
  })

  it('checks again when a settled check’s settings change, and when they change back', async () => {
    const client = createFakeRpcClient()
    await mount(client)
    await reply(calls(client, 'bots.tools.list')[0], {
      own: [linear],
      inherited: [],
      checkBasis: 'a'
    })
    await reply(calls(client, 'bots.tools.problems')[0], { problems: failed, checkBasis: 'a' })
    expect(page!.problems).toEqual(failed)
    await mount(client, 1)
    await reply(calls(client, 'bots.tools.list')[1], {
      own: [linear],
      inherited: [],
      checkBasis: 'b'
    })
    expect(calls(client, 'bots.tools.problems')).toHaveLength(2)
    await reply(calls(client, 'bots.tools.problems')[1], { problems: {}, checkBasis: 'b' })
    await mount(client, 2)
    await reply(calls(client, 'bots.tools.list')[2], {
      own: [linear],
      inherited: [],
      checkBasis: 'a'
    })
    expect(calls(client, 'bots.tools.problems')).toHaveLength(3)
    // The same settings again keep the settled check.
    await reply(calls(client, 'bots.tools.problems')[2], { problems: {}, checkBasis: 'a' })
    await mount(client, 3)
    await reply(calls(client, 'bots.tools.list')[3], {
      own: [linear],
      inherited: [],
      checkBasis: 'a'
    })
    expect(calls(client, 'bots.tools.problems')).toHaveLength(3)
  })

  it('never shows an answer run under other settings than the tools name', async () => {
    const client = createFakeRpcClient()
    await mount(client)
    await reply(calls(client, 'bots.tools.list')[0], {
      own: [linear],
      inherited: [],
      checkBasis: 'b'
    })
    await reply(calls(client, 'bots.tools.problems')[0], { problems: failed, checkBasis: 'a' })
    expect(page!.problems).toBeNull()
    // It reads the tools again and checks once more.
    expect(calls(client, 'bots.tools.list')).toHaveLength(2)
  })

  it('says a signed-in app is unconfirmed too when the check can’t run', async () => {
    const client = createFakeRpcClient()
    await mount(client)
    await reply(calls(client, 'bots.tools.list')[0], {
      own: [linear, signedIn],
      inherited: [],
      checkBasis: 'a'
    })
    await act(async () => {
      calls(client, 'bots.tools.problems')[0]?.reject(new Error('host unreachable'))
    })
    expect(page!.problems).toEqual({
      linear: expect.objectContaining({ kind: 'unconfirmed' }),
      notion: expect.objectContaining({ kind: 'unconfirmed' })
    })
  })
})

describe('shared Needs you status across settings', () => {
  let renderer: ReactTestRenderer | null = null
  let shared: ReturnType<typeof useSharedBotTools> = null
  const linear = { name: 'linear', detail: 'https://mcp.linear.app/mcp', remote: true }

  function Harness({ client, needsReads }: { client: FakeRpcClient; needsReads: number }) {
    useBotToolsPage(client, 'bot-1', 'all', 0, 'host-1')
    shared = useSharedBotTools(client, 'host-1', 'bot-1', true, needsReads)
    return null
  }

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    shared = null
  })

  it('keeps a newer page list basis when an older Needs you list answers last', async () => {
    const client = createFakeRpcClient()
    function OrderedHarness({ reads }: { reads: number }) {
      useBotToolsPage(client, 'bot-1', 'all', reads, 'host-list-order')
      shared = useSharedBotTools(client, 'host-list-order', 'bot-1', true, 0)
      return null
    }
    const lists = () => client.requests.filter((request) => request.method === 'bots.tools.list')
    const checks = () =>
      client.requests.filter((request) => request.method === 'bots.tools.problems')
    const reply = async (request: FakeRpcClient['requests'][number] | undefined, result: unknown) =>
      act(async () => {
        request?.resolve({ id: 'rpc', ok: true, result, _meta: { runtimeId: 'runtime-1' } })
      })
    await act(async () => {
      renderer = create(createElement(OrderedHarness, { reads: 0 }))
    })
    await reply(lists()[0], { own: [linear], inherited: [], checkBasis: 'a' })
    await act(async () => {
      renderer?.update(createElement(OrderedHarness, { reads: 1 }))
    })
    await reply(lists()[2], { own: [linear], inherited: [], checkBasis: 'b' })
    await reply(lists()[1], { own: [linear], inherited: [], checkBasis: 'a' })
    const failed = { linear: { kind: 'failed' } }
    await reply(checks()[1], { problems: failed, checkBasis: 'b' })
    expect(shared?.problems).toEqual(failed)
  })

  it('never lets a late check under older settings overwrite a newer list’s status', async () => {
    const client = createFakeRpcClient()
    const lists = () => client.requests.filter((request) => request.method === 'bots.tools.list')
    const reply = async (index: number, result: unknown) =>
      act(async () => {
        lists()[index]?.resolve({ id: 'rpc', ok: true, result, _meta: { runtimeId: 'runtime-1' } })
      })
    await act(async () => {
      renderer = create(createElement(Harness, { client, needsReads: 0 }))
    })
    // The page reads under A and starts its check; Needs you reads under A too.
    await reply(0, { own: [linear], inherited: [], checkBasis: 'a' })
    await reply(1, { own: [linear], inherited: [], checkBasis: 'a' })
    const check = client.requests.find((request) => request.method === 'bots.tools.problems')
    // The Arguments change: Needs you reads the list again and publishes B.
    await act(async () => {
      renderer?.update(createElement(Harness, { client, needsReads: 1 }))
    })
    await reply(2, { own: [linear], inherited: [], checkBasis: 'b' })
    // The page's check, still under A, answers late.
    await act(async () => {
      check?.resolve({
        id: 'rpc',
        ok: true,
        result: { problems: { linear: { kind: 'failed' } }, checkBasis: 'a' },
        _meta: { runtimeId: 'runtime-1' }
      })
    })
    expect(shared?.problems).toEqual({})
  })
})
