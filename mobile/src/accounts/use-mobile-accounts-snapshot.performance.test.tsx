// PR #53955 sent redundant settings reads on focus while the host's change stream was live.
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { HostSettingsChangeEventsContext } from '../query/settings-query-signal'
import { accountsSnapshotKey, setAccountsSnapshot } from './accounts-snapshot-stream'
import { useMobileAccountsSnapshot } from './use-mobile-accounts-snapshot'

let renderer: ReactTestRenderer | undefined
let queryClient: QueryClient | undefined

afterEach(async () => {
  await act(async () => renderer?.unmount())
  renderer = undefined
  queryClient?.clear()
  queryClient = undefined
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

async function mountAccounts(count: number, settingsEventsSupported: boolean) {
  vi.useFakeTimers()
  vi.setSystemTime(10_000)
  focusManager.setFocused(true)
  const connectedAt = Date.now()
  const client = createFakeRpcClient({ getLastConnectedAt: () => connectedAt })
  const accounts = Array.from({ length: count }, (_, index) => ({
    id: `account-${index}`,
    email: `account-${index}@example.test`
  }))
  const settingsRequests = () => client.requests.filter(({ method }) => method === 'settings.get')
  let orderedCount = 0

  function Accounts() {
    const { orderedAccounts } = useMobileAccountsSnapshot({
      hostId: 'host-1',
      client,
      connState: 'connected',
      lastConnectedAt: connectedAt
    })
    orderedCount = orderedAccounts.claude.length
    return null
  }

  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient = cache
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={cache}>
        <HostSettingsChangeEventsContext.Provider value={settingsEventsSupported}>
          <Accounts />
        </HostSettingsChangeEventsContext.Provider>
      </QueryClientProvider>
    )
  })

  expect(settingsRequests()).toHaveLength(1)
  await act(async () => {
    client.streams
      .find(({ method }) => method === 'runtime.clientEvents.subscribe')!
      .emit({
        type: 'ready'
      })
    client.streams
      .find(({ method }) => method === 'accounts.subscribe')!
      .emit({
        type: 'snapshot',
        snapshot: {
          claude: { accounts, activeAccountId: null },
          codex: { accounts: [], activeAccountId: null },
          rateLimits: {
            claude: null,
            codex: null,
            inactiveClaudeAccounts: [],
            inactiveCodexAccounts: []
          }
        }
      })
    settingsRequests()[0]!.resolve(
      rpcSuccess('order', {
        settings: {
          providerAccountOrder: { claude: accounts.map(({ id }) => id) }
        }
      })
    )
    await vi.advanceTimersByTimeAsync(1)
  })
  expect(orderedCount).toBe(count)

  return settingsRequests
}

async function foreground() {
  await act(async () => focusManager.setFocused(false))
  await act(async () => {
    focusManager.setFocused(true)
    await vi.advanceTimersByTimeAsync(1)
  })
}

it.each([100, 1_000])(
  'does not reread settings on unchanged focus with %i accounts',
  async (count) => {
    const settingsRequests = await mountAccounts(count, true)
    await foreground()
    await foreground()
    expect(settingsRequests()).toHaveLength(1)
  }
)

function snapshotFor(email: string) {
  return {
    claude: {
      accounts: [{ id: email, email }],
      activeAccountId: null
    },
    codex: {
      accounts: [],
      activeAccountId: null
    },
    rateLimits: {
      claude: null,
      codex: null,
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: []
    }
  }
}

it.each([
  ['a newer Home stream snapshot', snapshotFor('new@example.test')],
  ['an invalid Home stream snapshot', null]
])('keeps %s from being refilled by a pending accounts.list reply', async (_, homeSnapshot) => {
  vi.useFakeTimers()
  vi.setSystemTime(10_000)
  focusManager.setFocused(true)
  const connectedAt = Date.now()
  const client = createFakeRpcClient({ getLastConnectedAt: () => connectedAt })
  const hostId = 'host-1'
  let model: ReturnType<typeof useMobileAccountsSnapshot> | undefined
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient = cache

  function Accounts() {
    model = useMobileAccountsSnapshot({
      hostId,
      client,
      connState: 'connected',
      lastConnectedAt: connectedAt
    })
    return null
  }

  await act(async () => {
    renderer = create(
      <QueryClientProvider client={cache}>
        <HostSettingsChangeEventsContext.Provider value={false}>
          <Accounts />
        </HostSettingsChangeEventsContext.Provider>
      </QueryClientProvider>
    )
  })

  await act(async () => {
    const settingsRequest = client.requests.find(({ method }) => method === 'settings.get')
    settingsRequest?.resolve(rpcSuccess('order', { settings: { providerAccountOrder: {} } }))
    await vi.advanceTimersByTimeAsync(1)
  })

  const refreshPromise = model!.refresh()
  await act(async () => {
    await Promise.resolve()
  })
  const accountsRequest = client.requests.find(({ method }) => method === 'accounts.list')
  expect(accountsRequest).toBeDefined()

  await act(async () => {
    for (const request of client.requests.filter(({ method }) => method === 'settings.get')) {
      request.resolve(rpcSuccess('order', { settings: { providerAccountOrder: {} } }))
    }
    setAccountsSnapshot(cache, hostId, homeSnapshot)
    accountsRequest!.resolve(rpcSuccess('accounts', snapshotFor('old@example.test')))
    await refreshPromise
  })

  expect(cache.getQueryData(accountsSnapshotKey(hostId))).toEqual(homeSnapshot)
})
