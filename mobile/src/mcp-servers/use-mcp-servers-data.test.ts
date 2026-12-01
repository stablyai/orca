import { createElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useMcpServersData } from './use-mcp-servers-data'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
}))
vi.mock('expo-router', () => ({ useFocusEffect: () => {} }))
vi.mock('../query/host-connection-invalidation', () => ({
  useHostConnectionInvalidation: () => {}
}))
vi.mock('../query/host-event-router', () => ({
  useHostEventRouter: () => {},
  refetchHostQueryAfterInFlight: () => {}
}))

type Data = ReturnType<typeof useMcpServersData>

const emptyServerList = { servers: [], agentFiles: { grok: false, cursor: false, droid: false } }

describe('useMcpServersData workspacesLoaded', () => {
  let renderer: ReactTestRenderer | null = null
  let queryClient: QueryClient | null = null

  afterEach(async () => {
    if (renderer) {
      await act(async () => {
        renderer?.unmount()
      })
      renderer = null
    }
    queryClient?.clear()
    queryClient = null
  })

  it('keeps workspacesLoaded false when either repos or folders catalog read fails, and recovers on reread', async () => {
    const baseClient = createFakeRpcClient()
    let failFolders = true
    let seq = 0
    const client = {
      ...baseClient,
      sendRequest: async (method: string) => {
        const id = `rpc-${++seq}`
        if (method === 'mcpServers.list') {
          return { id, ok: true as const, result: emptyServerList }
        }
        if (method === 'mcpServers.discover') {
          return { id, ok: true as const, result: { servers: [] } }
        }
        if (method === 'preflight.detectAgents') {
          return { id, ok: true as const, result: { agents: ['claude'] } }
        }
        if (method === 'repo.list') {
          return {
            id,
            ok: true as const,
            result: {
              repos: [{ id: 'repo-1', displayName: 'Orca', path: '/tmp/orca' }],
              snapshotId: 'snap-1',
              repoIconIds: {}
            }
          }
        }
        if (method === 'folderWorkspace.list') {
          if (failFolders) {
            return {
              id,
              ok: false as const,
              error: { code: 'internal_error', message: 'folder read failed' }
            }
          }
          return {
            id,
            ok: true as const,
            result: {
              folderWorkspaces: [{ id: 'folder-1', name: 'Notes', folderPath: '/tmp/notes' }]
            }
          }
        }
        return { id, ok: true as const, result: {} }
      }
    }

    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } }
    })
    let latest: Data | null = null
    function Harness() {
      latest = useMcpServersData('host-1', client, true, { online: true })
      return null
    }

    await act(async () => {
      renderer = create(
        createElement(QueryClientProvider, { client: queryClient! }, createElement(Harness))
      )
    })
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    // Folder catalog errored (isPending === false, isSuccess === false): must NOT report workspacesLoaded.
    expect(latest!.workspacesLoaded).toBe(false)
    expect(latest!.workspaces.map((w) => w.key)).toEqual(['repo-1'])

    failFolders = false
    await act(async () => {
      await latest!.reread()
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(latest!.workspacesLoaded).toBe(true)
    expect(latest!.workspaces.map((w) => w.key)).toEqual(['repo-1', 'folder:folder-1'])
  })
})
