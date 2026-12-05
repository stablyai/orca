import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useMcpServersData } from './use-mcp-servers-data'
import { McpServerSchema } from './mcp-server-operations'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))

vi.mock('expo-router', () => ({
  useFocusEffect: () => {}
}))

vi.mock('../query/host-connection-invalidation', () => ({
  useHostConnectionInvalidation: () => {}
}))

vi.mock('../query/host-event-router', () => ({
  useHostEventRouter: () => {},
  refetchHostQueryAfterInFlight: () => {}
}))

let renderer: ReactTestRenderer | null = null
let queryClient: QueryClient | null = null

afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
  queryClient?.clear()
  queryClient = null
  vi.restoreAllMocks()
})

async function mountAndSettle(outcomes: {
  repos: { ok: true; result: unknown } | { ok: false; error: Error }
  folders: { ok: true; result: unknown } | { ok: false; error: Error }
  basis?: string
}) {
  const client = createFakeRpcClient()
  queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 }
    }
  })

  let latest: ReturnType<typeof useMcpServersData> | null = null
  function Harness() {
    latest = useMcpServersData('host-1', client, true, { online: true })
    return null
  }

  await act(async () => {
    renderer = create(
      createElement(QueryClientProvider, { client: queryClient! }, createElement(Harness))
    )
  })

  let handled = 0
  const settle = async () => {
    for (let round = 0; round < 5; round += 1) {
      await act(async () => {
        while (handled < client.requests.length) {
          const req = client.requests[handled]!
          handled += 1
          if (req.method === 'repo.list') {
            if (outcomes.repos.ok) {
              req.resolve({ id: String(handled), ok: true, result: outcomes.repos.result })
            } else {
              req.reject(outcomes.repos.error)
            }
          } else if (req.method === 'folderWorkspace.list') {
            if (outcomes.folders.ok) {
              req.resolve({ id: String(handled), ok: true, result: outcomes.folders.result })
            } else {
              req.reject(outcomes.folders.error)
            }
          } else if (req.method === 'mcpServers.list') {
            req.resolve({
              id: String(handled),
              ok: true,
              result: {
                servers: [],
                agentFiles: { grok: false, cursor: false, droid: false },
                checkBasis: outcomes.basis
              }
            })
          } else if (req.method === 'mcpServers.discover') {
            req.resolve({ id: String(handled), ok: true, result: { servers: [] } })
          } else if (req.method === 'preflight.detectAgents') {
            req.resolve({ id: String(handled), ok: true, result: [] })
          } else {
            req.resolve({ id: String(handled), ok: true, result: {} })
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
    }
  }
  await settle()

  return {
    state: latest!,
    current: () => latest!,
    settle,
    methods: () => client.requests.map((req) => req.method)
  }
}

describe('useMcpServersData workspacesLoaded', () => {
  const sampleRepo = { id: 'r1', displayName: 'orca', path: '/tmp/orca' }
  const sampleFolder = { id: 'f1', name: 'Notes', folderPath: '/tmp/notes' }

  it.each(['applyServer', 'applyServers', 'applyAgentFiles'] as const)(
    '%s keeps the time of the host observation whose check basis it retains',
    async (operation) => {
      const { current, settle } = await mountAndSettle({
        repos: { ok: true, result: { repos: [] } },
        folders: { ok: true, result: { folderWorkspaces: [] } },
        basis: 'a'
      })
      const readAt = current().listUpdatedAt
      expect(readAt).toEqual(expect.any(Number))
      vi.spyOn(Date, 'now').mockReturnValue(readAt! + 10_000)
      const server = McpServerSchema.parse({
        id: 'id-1',
        name: 'docs',
        detail: 'https://mcp.example.com',
        transport: 'http'
      })
      await act(async () => {
        if (operation === 'applyServer') {
          current().applyServer(server)
        } else if (operation === 'applyServers') {
          current().applyServers([server])
        } else {
          current().applyAgentFiles({ grok: true, cursor: false, droid: false, antigravity: false })
        }
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(current().list?.checkBasis).toBe('a')
      if (operation === 'applyAgentFiles') {
        expect(current().list?.agentFiles.grok).toBe(true)
      } else {
        expect(current().list?.servers.map((entry) => entry.id)).toEqual(['id-1'])
      }
      expect(current().listUpdatedAt).toBe(readAt)
      await act(async () => {
        void current().reread()
      })
      await settle()
      expect(current().listUpdatedAt).toBe(readAt! + 10_000)
    }
  )

  it('keeps workspacesLoaded false when repo catalog read fails', async () => {
    const { state } = await mountAndSettle({
      repos: { ok: false, error: new Error('repo catalog failed') },
      folders: { ok: true, result: { folderWorkspaces: [sampleFolder] } }
    })
    expect(state.workspacesLoaded).toBe(false)
  })

  it('keeps workspacesLoaded false when folder catalog read fails', async () => {
    const { state } = await mountAndSettle({
      repos: { ok: true, result: { repos: [sampleRepo] } },
      folders: { ok: false, error: new Error('folder catalog failed') }
    })
    expect(state.workspacesLoaded).toBe(false)
  })

  it('sets workspacesLoaded true only when both repo and folder catalog reads succeed', async () => {
    const { state } = await mountAndSettle({
      repos: { ok: true, result: { repos: [sampleRepo] } },
      folders: { ok: true, result: { folderWorkspaces: [sampleFolder] } }
    })
    expect(state.workspacesLoaded).toBe(true)
    expect(state.workspaces.map((w) => w.key)).toEqual(['r1', 'folder:f1'])
  })

  it('retries an errored catalog read on reread and recovers workspacesLoaded', async () => {
    type Outcome = { ok: true; result: unknown } | { ok: false; error: Error }
    const outcomes: { repos: Outcome; folders: Outcome } = {
      repos: { ok: true, result: { repos: [sampleRepo] } },
      folders: { ok: false, error: new Error('folder catalog failed') }
    }
    const { current, settle } = await mountAndSettle(outcomes)
    expect(current().workspacesLoaded).toBe(false)

    outcomes.folders = { ok: true, result: { folderWorkspaces: [sampleFolder] } }
    await act(async () => {
      void current().reread()
    })
    await settle()

    expect(current().workspacesLoaded).toBe(true)
    expect(current().workspaces.map((w) => w.key)).toEqual(['r1', 'folder:f1'])
  })
})
