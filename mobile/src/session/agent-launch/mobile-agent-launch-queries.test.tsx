import { createElement } from 'react'
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { PREFLIGHT_OTHER_RUNTIME_REFUSAL_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/protocol/preflight-runtime-capabilities'
import {
  HOST_LIST_TARGET,
  hostRepoCatalogQuery,
  NO_HOST_LIST_INPUT
} from '../../host-screen/catalog/host-list-queries'
import {
  createFakeRpcClient,
  rpcSuccess,
  type FakeRpcClient
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostQueryOptions } from '../../query/host-query'
import { FLOATING_WORKSPACE_WORKTREE_ID } from '../floating-workspace'
import { useMobileAgentLaunchQueries } from './mobile-agent-launch-queries'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))

const HOST_ID = 'host-1'
const DETECTED_AGENTS = [{ id: 'claude', installed: true }]

async function flushQueries(): Promise<void> {
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve()
    }
    await new Promise<void>((resolve) => notifyManager.schedule(resolve))
  }
}

let mounted: ReactTestRenderer | null = null
let queryClient: QueryClient | null = null
let client: FakeRpcClient | null = null

afterEach(async () => {
  await act(async () => {
    for (const req of client?.requests ?? []) {
      req.resolve(rpcSuccess('cleanup', { repos: [] }))
    }
    await flushQueries()
  })
  act(() => {
    mounted?.unmount()
  })
  mounted = null
  queryClient?.clear()
  queryClient = null
  client = null
})

it.each([
  { label: 'folder', worktreeId: 'folder:notes' },
  { label: 'floating', worktreeId: FLOATING_WORKSPACE_WORKTREE_ID }
])(
  'detects $label workspace agents without waiting for an in-flight repo catalog read',
  async ({ worktreeId }) => {
    client = createFakeRpcClient({ getLastConnectedAt: () => 1_000 })
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const activeClient = client
    const activeQueryClient = queryClient

    // Leave repo.list unresolved to model a cold-session or refresh catalog read still in flight.
    void activeQueryClient.prefetchQuery(
      hostQueryOptions(
        hostRepoCatalogQuery,
        activeClient,
        HOST_ID,
        HOST_LIST_TARGET,
        NO_HOST_LIST_INPUT
      )
    )

    let latest: ReturnType<typeof useMobileAgentLaunchQueries> | null = null
    function Harness() {
      latest = useMobileAgentLaunchQueries({
        hostId: HOST_ID,
        client: activeClient,
        worktreeId,
        hostCapabilities: [PREFLIGHT_OTHER_RUNTIME_REFUSAL_RUNTIME_CAPABILITY],
        enabled: true
      })
      return null
    }

    act(() => {
      mounted = create(
        createElement(QueryClientProvider, { client: activeQueryClient }, createElement(Harness))
      )
    })
    await act(async () => {
      await flushQueries()
      const detectReq = activeClient.requests.find((req) => req.method === 'preflight.detectAgents')
      detectReq?.resolve(rpcSuccess('detect', DETECTED_AGENTS))
      await flushQueries()
    })

    expect(latest!.detection.data).toEqual({
      kind: 'detected',
      detectedAgents: DETECTED_AGENTS,
      repo: null
    })
  }
)
