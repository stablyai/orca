import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import {
  HOST_LIST_TARGET,
  NO_HOST_LIST_INPUT,
  hostRepoCatalogQuery
} from '../../../host-screen/catalog/host-list-queries'
import { hostQueryKey } from '../../../query/host-query-key'
import {
  createFakeRpcClient,
  flushBridge,
  rpcSuccess,
  type FakeRpcClient
} from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { LAST_VISITED_WORKTREE_STORAGE_KEY } from '../../../worktree/navigation/last-visited-worktree-repo'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'
import { resolveFormHost } from '../modal/new-workspace-form-host'
import { useDesktopDefaultWorktreeHost } from './use-desktop-default-worktree-host'
import { useNewWorkspaceRepositories } from './use-new-workspace-repositories'
import { useNewWorkspaceRuntimeContext } from './use-new-workspace-runtime-context'

const storage = vi.hoisted(() => {
  const values = new Map<string, string>()
  return {
    getItem: async (key: string) => values.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      values.set(key, value)
    },
    removeItem: async (key: string) => {
      values.delete(key)
    }
  }
})

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: storage
}))

function makeRepo(
  id: string,
  displayName: string,
  executionHostId?: ExecutionHostId
): MobileWorkspaceRepo {
  return {
    id,
    displayName,
    path: `/repos/${displayName}`,
    kind: 'git',
    upstream: { owner: 'acme', repo: displayName },
    ...(executionHostId ? { executionHostId } : {})
  }
}

let hostCounter = 0
function nextHostId(): string {
  hostCounter += 1
  return `host-sta-25557-${hostCounter}`
}

function seedCachedDesktopRepos(
  queryClient: QueryClient,
  hostId: string,
  repos: MobileWorkspaceRepo[]
): void {
  queryClient.setQueryData(
    hostQueryKey(hostId, hostRepoCatalogQuery.family, HOST_LIST_TARGET, NO_HOST_LIST_INPUT),
    { catalog: repos, icons: new Map() }
  )
}

describe('useNewWorkspaceRepositories default-host selection (STA-25557)', () => {
  let renderer: ReactTestRenderer | undefined
  let queryClient: QueryClient | undefined

  beforeEach(async () => {
    await storage.removeItem(LAST_VISITED_WORKTREE_STORAGE_KEY)
  })

  afterEach(async () => {
    await act(async () => renderer?.unmount())
    renderer = undefined
    queryClient?.clear()
    queryClient = undefined
  })

  function mountModalHooks(args: {
    hostId: string
    desktopClient: FakeRpcClient
    serverClients?: ReadonlyMap<ExecutionHostId, RpcClient>
    cachedDesktopRepos?: MobileWorkspaceRepo[]
    initialRepo?: { id: string; executionHostId: ExecutionHostId }
  }) {
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient = cache
    if (args.cachedDesktopRepos) {
      seedCachedDesktopRepos(cache, args.hostId, args.cachedDesktopRepos)
    }

    let latestCatalog: ReturnType<typeof useNewWorkspaceRepositories> | undefined

    function Harness({
      serverClients
    }: {
      serverClients?: ReadonlyMap<ExecutionHostId, RpcClient>
    }) {
      const desktopDefaultHost = useDesktopDefaultWorktreeHost(args.hostId)
      const repoCatalog = useNewWorkspaceRepositories({
        client: args.desktopClient,
        serverClients,
        hostId: args.hostId,
        visible: true,
        defaultWorktreeHostId: desktopDefaultHost.defaultWorktreeHostId,
        initialRepo: args.initialRepo
      })
      const { repoServer, client } = resolveFormHost({
        group: null,
        selectedRepo: repoCatalog.selectedRepo,
        serverClients,
        desktopClient: args.desktopClient
      })
      const runtime = useNewWorkspaceRuntimeContext(client, true, args.hostId, repoServer)
      desktopDefaultHost.observeDesktopRuntime(!repoServer, runtime)
      latestCatalog = repoCatalog
      return null
    }

    return {
      mount: async () => {
        await act(async () => {
          renderer = create(
            <QueryClientProvider client={cache}>
              <Harness serverClients={args.serverClients} />
            </QueryClientProvider>
          )
          await flushBridge()
        })
      },
      updateServerClients: async (next: ReadonlyMap<ExecutionHostId, RpcClient>) => {
        await act(async () => {
          renderer!.update(
            <QueryClientProvider client={cache}>
              <Harness serverClients={next} />
            </QueryClientProvider>
          )
          await flushBridge()
        })
      },
      catalog: () => latestCatalog!
    }
  }

  it('seeds selection immediately while desktop settings.get is pending, then upgrades to the matching project on the configured default host', async () => {
    const hostId = nextHostId()
    const serverHostId: ExecutionHostId = 'runtime:srv-1'
    const desktopClient = createFakeRpcClient()
    const serverClient = createFakeRpcClient()
    const serverClients = new Map<ExecutionHostId, RpcClient>([[serverHostId, serverClient]])

    const desktopRepoA = makeRepo('repo-a-local', 'alpha')
    const desktopRepoB = makeRepo('repo-b-local', 'beta')
    const serverRepoZ = makeRepo('repo-z-srv', 'zeta', serverHostId)
    const serverRepoB = makeRepo('repo-b-srv', 'beta', serverHostId)

    await storage.setItem(
      LAST_VISITED_WORKTREE_STORAGE_KEY,
      JSON.stringify({ hostId, worktreeId: 'repo-b-local::/worktrees/beta' })
    )

    const harness = mountModalHooks({
      hostId,
      desktopClient,
      serverClients,
      cachedDesktopRepos: [desktopRepoA, desktopRepoB]
    })
    await harness.mount()

    // STA-25557: Must select immediately before settings.get resolves (never blank/disabled).
    expect(harness.catalog().selectedRepo?.id).toBe('repo-b-local')

    // Desktop replies with a configured default host before server repos arrive: selection stays populated.
    const settingsReq = desktopClient.requests.find((req) => req.method === 'settings.get')
    expect(settingsReq).toBeDefined()
    await act(async () => {
      settingsReq!.resolve(
        rpcSuccess('settings-1', { settings: { defaultWorktreeHostId: serverHostId } })
      )
      await flushBridge()
    })
    expect(harness.catalog().selectedRepo?.id).toBe('repo-b-local')

    // Server repos arrive slightly later: upgrades to the matching project (beta), not just the first server repo (zeta).
    const serverRepoReq = serverClient.requests.find((req) => req.method === 'repo.list')
    expect(serverRepoReq).toBeDefined()
    await act(async () => {
      serverRepoReq!.resolve(rpcSuccess('srv-repos', { repos: [serverRepoZ, serverRepoB] }))
      await flushBridge()
    })
    expect(harness.catalog().selectedRepo?.id).toBe('repo-b-srv')
    expect(harness.catalog().selectedRepo?.executionHostId).toBe(serverHostId)
  })

  it('does not overwrite a manual repo selection when the desktop default host arrives later', async () => {
    const hostId = nextHostId()
    const serverHostId: ExecutionHostId = 'runtime:srv-1'
    const desktopClient = createFakeRpcClient()
    const serverClient = createFakeRpcClient()
    const serverClients = new Map<ExecutionHostId, RpcClient>([[serverHostId, serverClient]])

    const desktopRepoA = makeRepo('repo-a-local', 'alpha')
    const desktopRepoB = makeRepo('repo-b-local', 'beta')
    const serverRepoB = makeRepo('repo-b-srv', 'beta', serverHostId)

    const harness = mountModalHooks({
      hostId,
      desktopClient,
      serverClients,
      cachedDesktopRepos: [desktopRepoA, desktopRepoB]
    })
    await harness.mount()

    expect(harness.catalog().selectedRepo?.id).toBe('repo-a-local')

    await act(async () => {
      harness.catalog().setSelectedRepo(desktopRepoB)
      await flushBridge()
    })
    expect(harness.catalog().selectedRepo?.id).toBe('repo-b-local')

    const settingsReq = desktopClient.requests.find((req) => req.method === 'settings.get')!
    const serverRepoReq = serverClient.requests.find((req) => req.method === 'repo.list')!
    await act(async () => {
      settingsReq.resolve(
        rpcSuccess('settings-manual', { settings: { defaultWorktreeHostId: serverHostId } })
      )
      serverRepoReq.resolve(rpcSuccess('srv-repos-manual', { repos: [serverRepoB] }))
      await flushBridge()
    })

    expect(harness.catalog().selectedRepo?.id).toBe('repo-b-local')
  })

  it('does not overwrite a selection locked by a picked source or group when the desktop default host arrives later', async () => {
    const hostId = nextHostId()
    const serverHostId: ExecutionHostId = 'runtime:srv-1'
    const desktopClient = createFakeRpcClient()
    const serverClient = createFakeRpcClient()
    const serverClients = new Map<ExecutionHostId, RpcClient>([[serverHostId, serverClient]])

    const desktopRepoA = makeRepo('repo-a-local', 'alpha')
    const desktopRepoB = makeRepo('repo-b-local', 'beta')
    const serverRepoA = makeRepo('repo-a-srv', 'alpha', serverHostId)
    const serverRepoB = makeRepo('repo-b-srv', 'beta', serverHostId)

    const harness = mountModalHooks({
      hostId,
      desktopClient,
      serverClients,
      cachedDesktopRepos: [desktopRepoA, desktopRepoB]
    })
    await harness.mount()

    expect(harness.catalog().selectedRepo?.id).toBe('repo-a-local')

    // Locking auto-selection (as a picked source or group does) prevents late swap even without changing repo.
    harness.catalog().lockAutoSelection()

    const settingsReq = desktopClient.requests.find((req) => req.method === 'settings.get')!
    const serverRepoReq = serverClient.requests.find((req) => req.method === 'repo.list')!
    await act(async () => {
      settingsReq.resolve(
        rpcSuccess('settings-2', { settings: { defaultWorktreeHostId: serverHostId } })
      )
      serverRepoReq.resolve(rpcSuccess('srv-repos-2', { repos: [serverRepoA, serverRepoB] }))
      await flushBridge()
    })

    expect(harness.catalog().selectedRepo?.id).toBe('repo-a-local')
  })

  it('keeps a manual target across a missing listing, even with a same-id desktop copy', async () => {
    const serverId = 'runtime:build'
    const desktopRepo = makeRepo('app', 'app')
    const serverRepo = makeRepo('app', 'app', serverId)
    const harness = mountModalHooks({
      hostId: nextHostId(),
      desktopClient: createFakeRpcClient(),
      cachedDesktopRepos: [desktopRepo]
    })
    await harness.mount()

    async function listServer() {
      const server = createFakeRpcClient()
      await harness.updateServerClients(new Map([[serverId, server]]))
      const request = server.requests.find((req) => req.method === 'repo.list')!
      await act(async () => {
        request.resolve(rpcSuccess('server-repos', { repos: [serverRepo] }))
        await flushBridge()
      })
    }

    await listServer()
    await act(async () => harness.catalog().setSelectedRepo(serverRepo))
    expect(harness.catalog().selectedRepo?.executionHostId).toBe(serverId)
    await harness.updateServerClients(new Map())
    expect(harness.catalog().selectedRepo).toBeNull()
    await listServer()
    expect(harness.catalog().selectedRepo?.executionHostId).toBe(serverId)

    await harness.updateServerClients(new Map())
    await act(async () => harness.catalog().setSelectedRepo(desktopRepo))
    await listServer()
    expect(harness.catalog().selectedRepo).toEqual(desktopRepo)
  })

  it('does not yank back to a default server after it drops mid-form and reconnects', async () => {
    const hostId = nextHostId()
    const serverHostId: ExecutionHostId = 'runtime:srv-1'
    const desktopClient = createFakeRpcClient()
    const serverClient = createFakeRpcClient()
    const serverClients = new Map<ExecutionHostId, RpcClient>([[serverHostId, serverClient]])

    const desktopRepo = makeRepo('repo-a-local', 'alpha')
    const serverRepo = makeRepo('repo-a-srv', 'alpha', serverHostId)

    const harness = mountModalHooks({
      hostId,
      desktopClient,
      serverClients,
      cachedDesktopRepos: [desktopRepo]
    })
    await harness.mount()

    const settingsReq = desktopClient.requests.find((req) => req.method === 'settings.get')!
    const serverRepoReq = serverClient.requests.find((req) => req.method === 'repo.list')!
    await act(async () => {
      settingsReq.resolve(
        rpcSuccess('settings-drop', { settings: { defaultWorktreeHostId: serverHostId } })
      )
      serverRepoReq.resolve(rpcSuccess('srv-drop-1', { repos: [serverRepo] }))
      await flushBridge()
    })
    expect(harness.catalog().selectedRepo?.id).toBe('repo-a-srv')

    // Server disconnects mid-form -> falls back to desktop repo and locks out later reconnect yanks.
    await harness.updateServerClients(new Map())
    expect(harness.catalog().selectedRepo?.id).toBe('repo-a-local')

    // Server reconnects later -> form stays on desktop repo.
    const reconnectedServerClient = createFakeRpcClient()
    await harness.updateServerClients(new Map([[serverHostId, reconnectedServerClient]]))
    const reconnectReq = reconnectedServerClient.requests.find((req) => req.method === 'repo.list')!
    await act(async () => {
      reconnectReq.resolve(rpcSuccess('srv-drop-2', { repos: [serverRepo] }))
      await flushBridge()
    })
    expect(harness.catalog().selectedRepo?.id).toBe('repo-a-local')
  })

  it('still receives desktop default host when a server repo auto-seeds before desktop settings reply', async () => {
    const hostId = nextHostId()
    const serverHostId: ExecutionHostId = 'runtime:srv-1'
    const desktopClient = createFakeRpcClient()
    const serverClient = createFakeRpcClient()
    const serverClients = new Map<ExecutionHostId, RpcClient>([[serverHostId, serverClient]])

    const desktopRepo = makeRepo('repo-a-local', 'alpha')
    const serverRepo = makeRepo('repo-a-srv', 'alpha', serverHostId)

    const harness = mountModalHooks({
      hostId,
      desktopClient,
      serverClients
    })
    await harness.mount()

    const desktopSettingsReq = desktopClient.requests.find((req) => req.method === 'settings.get')!
    const desktopRepoReq = desktopClient.requests.find((req) => req.method === 'repo.list')!
    const serverRepoReq = serverClient.requests.find((req) => req.method === 'repo.list')!

    // Server replies before desktop repos or desktop settings: immediately seeds server repo.
    await act(async () => {
      serverRepoReq.resolve(rpcSuccess('srv-first', { repos: [serverRepo] }))
      await flushBridge()
    })
    expect(harness.catalog().selectedRepo?.id).toBe('repo-a-srv')

    // Desktop settings arrives later (even after repoServer switched away from desktop) configured to 'local'.
    await act(async () => {
      desktopSettingsReq.resolve(
        rpcSuccess('settings-local', { settings: { defaultWorktreeHostId: 'local' } })
      )
      desktopRepoReq.resolve(rpcSuccess('desktop-repos', { repos: [desktopRepo] }))
      await flushBridge()
    })
    expect(harness.catalog().selectedRepo?.id).toBe('repo-a-local')
  })

  it('keeps explicit folder launches pinned to initialRepo even when another local repo is first and desktop default host differs', async () => {
    const hostId = nextHostId()
    const serverHostId: ExecutionHostId = 'runtime:srv-1'
    const desktopClient = createFakeRpcClient()
    const serverClient = createFakeRpcClient()
    const serverClients = new Map<ExecutionHostId, RpcClient>([[serverHostId, serverClient]])

    const otherDesktopRepo = makeRepo('other-repo', 'other')
    const folderRepo = makeRepo('folder-repo', 'alpha')
    const serverRepo = makeRepo('folder-repo-srv', 'alpha', serverHostId)

    const harness = mountModalHooks({
      hostId,
      desktopClient,
      serverClients,
      cachedDesktopRepos: [otherDesktopRepo, folderRepo],
      initialRepo: { id: 'folder-repo', executionHostId: 'local' }
    })
    await harness.mount()

    expect(harness.catalog().selectedRepo?.id).toBe('folder-repo')

    const settingsReq = desktopClient.requests.find((req) => req.method === 'settings.get')!
    const serverRepoReq = serverClient.requests.find((req) => req.method === 'repo.list')!
    await act(async () => {
      settingsReq.resolve(
        rpcSuccess('settings-folder', { settings: { defaultWorktreeHostId: serverHostId } })
      )
      serverRepoReq.resolve(rpcSuccess('srv-folder', { repos: [serverRepo] }))
      await flushBridge()
    })

    expect(harness.catalog().selectedRepo?.id).toBe('folder-repo')
  })
})
