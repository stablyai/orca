import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { ListRow } from '../components/list/ListGroup'
import { MobileAccountsScreen } from './MobileAccountsScreen'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: vi.fn() }) },
  Platform: { OS: 'ios', select: (options: { ios: unknown }) => options.ios },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  View: 'View',
  ScrollView: 'ScrollView',
  Text: 'Text',
  Pressable: 'Pressable',
  ActivityIndicator: 'Spinner'
}))
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'Safe',
  useSafeAreaInsets: () => ({ bottom: 0 })
}))
vi.mock('expo-router', () => ({
  useFocusEffect: vi.fn(),
  useLocalSearchParams: () => ({ hostId: 'host' })
}))
vi.mock('../navigation/route-handoff', () => ({ useRouteHandoff: () => ({}) }))
vi.mock('../host-catalog/host-store', () => ({
  peekHosts: () => [],
  loadHosts: async () => [{ id: 'host', name: 'Host' }]
}))
vi.mock('../transport/connection/host-client-hooks', () => ({
  useHostClient: () => ({ client, state: 'connected' }),
  useForceReconnect: () => null
}))
vi.mock('../transport/connection/client-context-connection-metrics', () => ({
  useHostConnectionInputs: () => ({ lastConnectedAt: 1 })
}))
vi.mock('../components/host-connection/HostOfflineBanner', () => ({
  useHostOfflineBanner: () => null
}))
vi.mock('../components/sheets/ConfirmModal', () => ({ ConfirmModal: () => null }))
vi.mock('../components/nav-bar/NavBarButton', async () => ({
  NavBarButton: 'Button',
  NavBarButtonOnSheetContext: (await import('react')).createContext(false)
}))
vi.mock('./provider-account-sections', () => ({ ProviderAccountSections: () => null }))
vi.mock('./sign-in/use-accounts-screen-sign-in', () => ({
  useAccountsScreenSignIn: () => ({
    supported: true,
    addRow: () => null,
    rowFor: () => ({ label: (name: string) => name })
  })
}))
vi.mock('./usage/usage-percentage-display-preference', () => ({
  useUsagePercentageDisplay: () => 'used'
}))
vi.mock('../platform/haptics/haptics', () => ({ triggerError: vi.fn(), triggerSelection: vi.fn() }))

vi.mock('../components/icons/AgentIcons', () => ({ ClaudeIcon: 'Claude', OpenAIIcon: 'OpenAI' }))
vi.mock('../components/feedback/TransientToast', () => ({
  TransientToast: () => null,
  useTransientToast: () => ({})
}))
vi.mock('../components/nav-bar/NavBar', () => ({
  NavBar: ({ trailing }: { trailing: unknown }) => trailing
}))
vi.mock('./MobileAccountsLoadState', () => ({ MobileAccountsLoadState: () => null }))
const client = createFakeRpcClient({ getLastConnectedAt: () => 1 })
function snapshot(activeAccountId: string | null, percent: number | null) {
  return {
    claude: { accounts: [{ id: 'saved', email: 'saved@example.test' }], activeAccountId },
    codex: { accounts: [], activeAccountId: null },
    rateLimits: {
      claude:
        percent === null
          ? null
          : {
              provider: 'claude',
              status: 'ok',
              updatedAt: Date.now(),
              session: { usedPercent: percent, windowMinutes: 300 },
              usageMetadata: {
                readingAccount: { accountId: activeAccountId, runtime: 'host', wslDistro: null }
              }
            },
      codex: null,
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    }
  }
}

it('keeps Claude usage on repeated default presses, switching back and a failed refresh', async () => {
  vi.useFakeTimers()
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  let screen!: ReactTestRenderer
  const row = (index: number) => screen.root.findAllByType(ListRow)[index]!
  const press = async (index: number) =>
    act(async () => {
      row(index)
        .findAll((node) => String(node.type) === 'Pressable')[0]
        ?.props.onPress()
    })
  const read = (index: number) =>
    row(index)
      .findAll((node) => String(node.type) === 'Text')
      .flatMap((node) => node.children)
  let consumed = 0
  const settle = async (data: ReturnType<typeof snapshot> | Error) => {
    await act(async () => {
      const pending = client.requests.slice(consumed)
      consumed = client.requests.length
      const request = pending.find((r) => r.method === 'accounts.list')!
      if (data instanceof Error) {
        request.reject(data)
      } else {
        request.resolve(rpcSuccess('list', data))
      }
      pending
        .find((r) => r.method === 'settings.get')!
        .resolve(rpcSuccess('order', { settings: {} }))
      await vi.advanceTimersByTimeAsync(1)
    })
  }
  try {
    await act(async () => {
      screen = create(
        createElement(QueryClientProvider, { client: cache }, createElement(MobileAccountsScreen))
      )
    })
    await act(async () => {
      client.streams
        .find((s) => s.method === 'accounts.subscribe')!
        .emit({ type: 'snapshot', snapshot: snapshot(null, 37) })
      client.requests
        .find((r) => r.method === 'settings.get')!
        .resolve(rpcSuccess('order', { settings: {} }))
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(row(0).props.selected).toBe(true)
    expect(read(0)).toContain('37%')
    const before = client.requests.length
    consumed = before
    for (let tap = 0; tap < 3; tap++) {
      await press(0)
    }
    expect(client.requests.slice(before).map((r) => r.method)).toEqual([])
    expect(row(0).props.selected).toBe(true)
    expect(read(0)).toContain('37%')
    for (const [index, id, percent] of [
      [1, 'saved', 61],
      [0, null, 24]
    ] as const) {
      await press(index)
      const request = client.requests.at(-1)!
      expect(request.method).toBe('accounts.selectClaude')
      expect(request.args[1]).toEqual({ accountId: id })
      await act(async () => {
        request.resolve(rpcSuccess('switch', {}))
      })
      await settle(snapshot(id, percent))
      expect(row(index).props.selected).toBe(true)
      expect(read(index)).toContain(percent + '%')
    }
    await act(async () => {
      screen.root.findByProps({ accessibilityLabel: 'Refresh accounts' }).props.onPress()
    })
    await settle(new Error('offline'))
    expect(row(0).props.selected).toBe(true)
    expect(read(0)).toContain('24%')
  } finally {
    act(() => screen?.unmount())
    cache.clear()
    vi.useRealTimers()
  }
})
