import { createElement } from 'react'
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_RUNTIME_CAPABILITY,
  AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY
} from '../../../../src/shared/agent-launch/contracts/agent-launch-runtime-capability'
import { AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY } from '../../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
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
import { useMobileNewTabChatAvailability } from './mobile-workspace-chat-availability-query'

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

it('shares a single project read across Windows workspaces while gating each runtime separately', async () => {
  const rpc = createFakeRpcClient({ getLastConnectedAt: () => 1_000 })
  client = rpc
  queryClient = new QueryClient()
  const agents = new Map<string, string[] | undefined>()
  function Probe({ id }: { id: string }) {
    const path = `C:/${id}`
    const worktreeId = `${id}::${path}`
    const result = useMobileNewTabChatAvailability({
      client: rpc,
      connected: true,
      open: true,
      hostId: HOST_ID,
      hostCapabilities: [
        AGENT_LAUNCH_RUNTIME_CAPABILITY,
        AGENT_LAUNCH_REPLAY_REQUIRED_RUNTIME_CAPABILITY,
        AGENT_LAUNCH_SURFACE_RUNTIME_CAPABILITY,
        AGENT_SESSION_PHONE_AVAILABILITY_RUNTIME_CAPABILITY
      ],
      structuredHost: true,
      allowChatOnly: true,
      worktreeId,
      target: { exec: 'local', worktree: worktreeId },
      detectedReady: true,
      detectionSettled: true,
      detectedRepo: { id, path },
      detectionError: false,
      settingsData: {},
      hasSettings: true,
      onWakeRelayedHost: () => {}
    })
    agents.set(id, result.availableChatAgents)
    return null
  }
  const cache = queryClient
  act(() => {
    mounted = create(
      createElement(
        QueryClientProvider,
        { client: cache },
        createElement(Probe, { id: 'native' }),
        createElement(Probe, { id: 'linux' })
      )
    )
  })
  await act(async () => {
    await flushQueries()
    const reads = rpc.requests.filter((request) => request.method === 'project.list')
    expect(reads.map((request) => request.args[1])).toEqual([{ deferInlineIcons: true }])
    reads[0].resolve(
      rpcSuccess('projects', {
        projects: [
          {
            id: 'group',
            sourceRepoIds: ['linux'],
            localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' }
          },
          { id: 'linux' },
          { id: 'native' }
        ]
      })
    )
    await flushQueries()
  })
  act(() => {
    rpc.streams
      .find((stream) => stream.method === 'agentSession.subscribeAvailability')
      ?.emit({
        type: 'availability',
        agents: [{ agent: 'codex', state: 'available', chatProgram: 'available' }]
      })
  })
  expect(agents.get('linux')).toBeUndefined()
  expect(agents.get('native')).toEqual(['codex'])
})

it.each([
  {
    label: 'its own pins',
    policy: rpcSuccess('policy', { settings: { agentPinnedModels: { codex: ['b', 'a'] } } }),
    expected: { codex: ['b', 'a'] }
  },
  {
    label: 'no pins without the setting',
    policy: rpcSuccess('policy', { settings: { defaultTuiAgent: 'codex' } }),
    expected: {}
  },
  {
    label: 'no pins without the method',
    policy: {
      id: 'policy',
      ok: false as const,
      error: { code: 'method_not_found', message: 'Unknown method' },
      _meta: { runtimeId: 'server' }
    },
    expected: {}
  }
])('gives a relayed server $label, never the desktop pins', async ({ policy, expected }) => {
  const paired = createFakeRpcClient({ getLastConnectedAt: () => 1_000 })
  const server: FakeRpcClient = {
    ...paired,
    requestRoute: () => ({ client: server, intermediary: paired })
  }
  client = paired
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient = cache
  let latest: ReturnType<typeof useMobileAgentLaunchQueries> | null = null
  function Harness() {
    latest = useMobileAgentLaunchQueries({
      hostId: HOST_ID,
      client: server,
      worktreeId: 'folder:notes',
      hostCapabilities: [],
      enabled: true
    })
    return null
  }
  act(() => {
    mounted = create(createElement(QueryClientProvider, { client: cache }, createElement(Harness)))
  })
  await act(async () => {
    await flushQueries()
    const answer = (method: string, response: typeof policy) =>
      paired.requests.find((request) => request.method === method)?.resolve(response)
    answer(
      'settings.get',
      rpcSuccess('settings', { settings: { agentPinnedModels: { codex: ['desktop'] } } })
    )
    answer('settings.getAgentLaunch', policy)
    await flushQueries()
  })

  expect(latest!.settings.data?.settings).toHaveProperty('agentPinnedModels', expected)
})
