// Opening the host screen retries a server its desktop marked too large for one reply, through the same
// fail-fast read view every host query uses, even while the screen's rows are fresh.
import { createElement } from 'react'
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { MobileRelayHost } from '../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

const server: MobileRelayHost = {
  hostId: 'runtime:big',
  label: 'Build box',
  health: 'available',
  relay: 'ready',
  rowChanges: true
}
vi.mock('../../worktree/execution-hosts/relay-hosts-feed', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  relayHostsFeed: () => ({ readAll: async () => [server], getSnapshot: () => [server] })
}))

const { hostObserverOptions } = await import('../../query/host-query')
const { HOME_ROWS_TOO_LARGE } = await import('../../home/home-wsl-host-agents')
const { homeWslHostRowsQuery } = await import('../../home/home-wsl-host-queries')
const { HOST_LIST_TARGET, NO_HOST_LIST_INPUT, hostServerWorkspacesQuery } =
  await import('./host-list-queries')
const { useRetryTooLargeServers } = await import('./use-retry-too-large-servers')

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

it('retries on open through the read view, refetches while fresh, and clears Home once it fits', async () => {
  let fits = false
  const sent: Record<string, unknown>[] = []
  const sendRequest = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    sent.push({ method, ...params })
    return {
      id: '1',
      ok: true,
      result: fits
        ? {
            snapshotId: 's1',
            worktrees: [{ hostId: server.hostId, worktreeId: 'wt', repoId: 'r' }]
          }
        : { worktrees: null, tooLarge: true }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reads use only these members.
  const client = {
    sendRequest,
    getState: () => 'connected',
    onStateChange: () => () => {}
  } as unknown as RpcClient
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const servers = new QueryObserver(
    queryClient,
    hostObserverOptions(hostServerWorkspacesQuery, client, 'desk', HOST_LIST_TARGET, {
      deltas: true
    })
  )
  const stop = servers.subscribe(() => {})
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  const homeRows = hostObserverOptions(
    homeWslHostRowsQuery,
    client,
    'desk',
    { exec: server.hostId },
    NO_HOST_LIST_INPUT
  ).queryKey
  queryClient.setQueryData(homeRows, HOME_ROWS_TOO_LARGE)

  const Screen = (props: { capabilities: readonly string[] }) => {
    useRetryTooLargeServers(client, 'desk', props.capabilities)
    return null
  }
  const render = (capabilities: readonly string[]) =>
    act(() => {
      const element = createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(Screen, { capabilities })
      )
      if (renderer) {
        renderer.update(element)
      } else {
        renderer = create(element)
      }
    })
  // The status read has not arrived yet: nothing is retried.
  render([])
  await Promise.resolve()
  expect(sent).toHaveLength(1)

  fits = true
  render([MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY])
  // The screen's rows are still fresh, yet the open reads the server once, with the retry.
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  expect(sent.map((params) => params.retryTooLarge ?? null)).toEqual([null, true])
  await vi.waitFor(() => expect(queryClient.getQueryState(homeRows)?.isInvalidated).toBe(true))

  await servers.refetch()
  expect(sent[2]?.retryTooLarge).toBeUndefined()
  stop()
  queryClient.clear()
})
