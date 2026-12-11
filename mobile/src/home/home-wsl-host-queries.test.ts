// Home reads the desktop's own WSL hosts' agents cheaply: only from a desktop that announces their row
// changes and answers with row deltas, only on a host's own notice, and never any other server's.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient, QueryObserver } from '@tanstack/react-query'
import {
  MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_ROWS_SERVER_DELTA_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY
} from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { HostSignalEvent } from '../query/host-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

const status = vi.hoisted((): { capabilities: string[] } => ({ capabilities: [] }))
const readHosts = vi.hoisted(() => vi.fn<() => Promise<MobileRelayHost[] | null>>(async () => []))

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))
vi.mock('../query/host-status-query', () => ({
  readHostStatusReply: async () => ({}),
  decodeHostStatusReply: () => ({ status: { capabilities: status.capabilities } })
}))
vi.mock('../worktree/execution-hosts/relay-hosts-feed', () => ({
  relayHostsFeed: () => ({ read: readHosts })
}))

const { homeWslHostRowsQuery, homeWslHostsQuery } = await import('./home-wsl-host-queries')
const { HOME_ROWS_TOO_LARGE } = await import('./home-wsl-host-agents')
const { hostObserverOptions } = await import('../query/host-query')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fetch hands the client only to the mocked status and host reads.
const client = {} as RpcClient
const read = { live: false, previousFromStore: false, hostId: 'desk-a' }
const host = (
  hostId: `runtime:${string}`,
  extra: Partial<MobileRelayHost> = {}
): MobileRelayHost => ({
  hostId,
  label: hostId,
  health: 'available',
  relay: 'ready',
  rowChanges: true,
  ...extra
})
const relaying = [
  MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY,
  MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY
]

describe('Home WSL host reads', () => {
  beforeEach(() => {
    readHosts.mockClear()
  })

  it('re-reads a WSL host only for its own row notice, never on a timer', () => {
    const signal = homeWslHostRowsQuery.signal
    const notice: HostSignalEvent = { type: 'relayHostRowsChanged', hostId: 'runtime:wsl' }
    expect(homeWslHostRowsQuery).not.toHaveProperty('refetchInterval')
    expect(homeWslHostsQuery).not.toHaveProperty('refetchInterval')
    expect(signal?.matches?.(notice, { exec: 'runtime:wsl' })).toBe(true)
    expect(signal?.matches?.(notice, { exec: 'runtime:other' })).toBe(false)
    expect(signal?.events).not.toContain('relayHostsChanged')
  })

  it.each([
    [
      'announces no row changes',
      relaying.filter((c) => c !== MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY)
    ],
    [
      'answers no row deltas',
      relaying.filter((c) => c !== MOBILE_RELAY_HOST_WORKTREE_DELTAS_RUNTIME_CAPABILITY)
    ]
  ])(
    'lists no hosts from a desktop that %s, so Home never re-reads a whole list',
    async (_case, capabilities) => {
      status.capabilities = capabilities
      expect(await homeWslHostsQuery.fetch(client, { exec: 'local' }, {}, undefined, read)).toEqual(
        []
      )
      expect(readHosts).not.toHaveBeenCalled()
    }
  )

  it('lists no paired servers from a desktop that would re-read one too large for a reply', async () => {
    status.capabilities = [...relaying, MOBILE_RELAY_HOST_ROWS_SERVER_DELTA_RUNTIME_CAPABILITY]
    const wsl = host('runtime:wsl', { wsl: { distro: 'Ubuntu' } })
    readHosts.mockResolvedValueOnce([wsl, host('runtime:paired-mac')])
    expect(await homeWslHostsQuery.fetch(client, { exec: 'local' }, {}, undefined, read)).toEqual([
      wsl
    ])
  })

  it('lists paired servers too from a desktop that reads them by server delta', async () => {
    status.capabilities = [
      ...relaying,
      MOBILE_RELAY_HOST_ROWS_SERVER_DELTA_RUNTIME_CAPABILITY,
      MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY
    ]
    const wsl = host('runtime:wsl', { wsl: { distro: 'Ubuntu' } })
    const paired = host('runtime:paired-mac')
    readHosts.mockResolvedValueOnce([
      wsl,
      paired,
      host('runtime:offline-mac', { health: 'disconnected' }),
      host('runtime:old-mac', { rowChanges: undefined }),
      host('runtime:outdated-mac', { relay: 'update-needed' })
    ])
    expect(await homeWslHostsQuery.fetch(client, { exec: 'local' }, {}, undefined, read)).toEqual([
      wsl,
      paired
    ])
  })

  it('lists only the desktop’s own WSL hosts that are up and announce their rows', async () => {
    status.capabilities = relaying
    const wsl = host('runtime:wsl', { wsl: { distro: 'Ubuntu' } })
    readHosts.mockResolvedValueOnce([
      wsl,
      host('runtime:paired-mac'),
      host('runtime:stopped', { wsl: { distro: 'Debian' }, health: 'disconnected' }),
      host('runtime:quiet', { wsl: { distro: 'Arch' }, rowChanges: undefined })
    ])
    expect(await homeWslHostsQuery.fetch(client, { exec: 'local' }, {}, undefined, read)).toEqual([
      wsl
    ])
  })

  it('reads a host’s rows again on focus only when a notice marked them stale meanwhile', async () => {
    const sendRequest = vi.fn(async (_method: string, params?: Record<string, unknown>) => ({
      ok: true,
      result: {
        snapshotId: `snap-${String(params?.afterSnapshotId ?? 0)}`,
        worktrees: [{ hostId: 'runtime:wsl', worktreeId: 'wt', repoId: 'r' }]
      }
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows read only sends requests on its client.
    const rowsClient = { sendRequest, getState: () => 'connected' } as unknown as RpcClient
    const queryClient = new QueryClient()
    // As QueryClientProvider does: focus reaches the cache.
    queryClient.mount()
    const options = hostObserverOptions(
      homeWslHostRowsQuery,
      rowsClient,
      'desk-a',
      { exec: 'runtime:wsl' },
      {}
    )
    const observer = new QueryObserver(queryClient, options)
    const stop = observer.subscribe(() => {})
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toHaveLength(1))
    // A minute later with nothing changed, focus would not read it again.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 60_000)
    expect(observer.shouldFetchOnWindowFocus()).toBe(false)
    // A notice while Home was blurred only marks it stale (host-event-router); the next focus reads it.
    await queryClient.invalidateQueries({ queryKey: options.queryKey, refetchType: 'none' })
    expect(observer.shouldFetchOnWindowFocus()).toBe(true)
    vi.useRealTimers()
    stop()
    queryClient.unmount()
    queryClient.clear()
  })

  it('keeps a failed rows read stale, with the last rows still shown, so it is read again', async () => {
    let fail = false
    const sendRequest = vi.fn(async () =>
      fail
        ? { ok: false, error: { code: 'remote_runtime_unavailable', message: 'down' } }
        : {
            ok: true,
            result: {
              snapshotId: 's1',
              worktrees: [{ hostId: 'runtime:wsl', worktreeId: 'wt', repoId: 'r' }]
            }
          }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows read only sends requests on its client.
    const rowsClient = { sendRequest, getState: () => 'connected' } as unknown as RpcClient
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const options = hostObserverOptions(
      homeWslHostRowsQuery,
      rowsClient,
      'desk-b',
      { exec: 'runtime:wsl' },
      {}
    )
    const observer = new QueryObserver(queryClient, options)
    const stop = observer.subscribe(() => {})
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toHaveLength(1))
    fail = true
    await observer.refetch()
    const result = observer.getCurrentResult()
    // The failed read is no fresh answer: the last rows stay, and the next focus or notice reads again.
    expect(result.isError).toBe(true)
    expect(result.data).toHaveLength(1)
    expect(observer.shouldFetchOnWindowFocus()).toBe(true)
    stop()
    queryClient.clear()
  })

  it('answers too large, not an error, when the desktop no longer reads the server', async () => {
    const sendRequest = vi.fn(async () => ({
      ok: true,
      result: { worktrees: null, tooLarge: true }
    }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows read only sends requests on its client.
    const rowsClient = { sendRequest, getState: () => 'connected' } as unknown as RpcClient
    const rows = await homeWslHostRowsQuery.fetch(
      rowsClient,
      { exec: 'runtime:big-mac' },
      {},
      undefined,
      read
    )
    expect(rows).toBe(HOME_ROWS_TOO_LARGE)
    // Home never asks a desktop to retry: only opening the host screen does.
    expect(JSON.stringify(sendRequest.mock.calls)).not.toContain('retryTooLarge')
  })
})
