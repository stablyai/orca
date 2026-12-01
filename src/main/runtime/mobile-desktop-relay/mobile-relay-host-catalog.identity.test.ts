import { describe, expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog, type ServerWorktreeRows } from './mobile-relay-host-catalog'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'

const environmentId = 'env-1'
const runtimeHostId = toRuntimeExecutionHostId(environmentId)

function listing(): MobileDesktopRelayListing {
  return {
    environments: [{ id: environmentId, name: 'Server', pairingRevision: 3, runtimeId: 'rt-1' }],
    // A reachable server: the cold-index path refreshes only a host the desktop can dial.
    statusByEnvironmentId: new Map([
      [
        environmentId,
        {
          status: {
            runtimeId: 'rt-1',
            rendererGraphEpoch: 0,
            graphStatus: 'ready',
            authoritativeWindowId: null,
            liveTabCount: 0,
            liveLeafCount: 0,
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
          },
          checkedAt: 0
        }
      ]
    ]),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  }
}

function catalogWithRefresh(
  rows: MobileRelayServerWorktreeRow[],
  refresh: () => Promise<void>
): MobileRelayHostCatalog {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog reads only these hooks.
  const hosts = {
    list: async () => listing()
  } as unknown as MobileDesktopRelayHosts
  const serverRows: ServerWorktreeRows = {
    sync: async () => {},
    refresh: async () => {
      await refresh()
      return undefined
    },
    rows: (environment) => (environment === environmentId ? rows : null)
  }
  return new MobileRelayHostCatalog({
    hosts,
    serverRows,
    hostLabelOverrides: () => new Map(),
    getWorkspaceSession: () => null
  })
}

function catalogWith(rows: MobileRelayServerWorktreeRow[]): MobileRelayHostCatalog {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog reads only these hooks.
  const hosts = {
    list: async () => listing()
  } as unknown as MobileDesktopRelayHosts
  const serverRows: ServerWorktreeRows = {
    sync: async () => {},
    refresh: async () => undefined,
    rows: (environment) => (environment === environmentId ? rows : null)
  }
  return new MobileRelayHostCatalog({
    hosts,
    serverRows,
    hostLabelOverrides: () => new Map(),
    getWorkspaceSession: () => null
  })
}

const app = {
  hostId: runtimeHostId,
  worktreeId: 'repo1::/home/dev/app',
  repoId: 'repo1',
  path: '/home/dev/app',
  branch: 'main',
  displayName: 'app'
} satisfies MobileRelayServerWorktreeRow

describe('MobileRelayHostCatalog 配对工作区 identity', () => {
  it('TC-002-1 正常：行含 instanceId 时补 path-free identityKey，按客户端执行主机命名', async () => {
    const catalog = catalogWith([{ ...app, worktreeInstanceId: 'inst-9' }])
    const context = await catalog.workspaceContext(runtimeHostId, app.worktreeId)
    expect(context?.identityKey).toBe('wt2:runtime%3Aenv-1:inst-9')
    expect(context?.worktreeId).toBe(app.worktreeId)
  })

  it('TC-002-2 边界：行无 instanceId 时不产 identity，不猜', async () => {
    const catalog = catalogWith([{ ...app }])
    const context = await catalog.workspaceContext(runtimeHostId, app.worktreeId)
    expect(context).not.toBeNull()
    expect(context?.identityKey).toBeUndefined()
  })

  it('TC-002-3 异常：非 runtime 执行主机不产配对 identity', async () => {
    const catalog = catalogWith([{ ...app, worktreeInstanceId: 'inst-9' }])
    expect(await catalog.workspaceContext('local', app.worktreeId)).toBeNull()
  })

  it('TC-002-4 正常：读到的行同时进入按 instanceId 反查的索引，返回服务端原始 worktreeId', async () => {
    const refresh = vi.fn(async () => undefined)
    const catalog = catalogWithRefresh([{ ...app, worktreeInstanceId: 'inst-9' }], refresh)
    await catalog.workspaceContext(runtimeHostId, app.worktreeId)
    // The context read already indexed the row, so the plugin lookup needs no refresh of its own.
    await expect(catalog.pairedWorktreeIdResolved(runtimeHostId, 'inst-9')).resolves.toBe(
      app.worktreeId
    )
    expect(refresh).not.toHaveBeenCalled()
  })

  it('TC-002-5 边界：instanceId 未命中或非 runtime 主机时回答 null', async () => {
    const catalog = catalogWith([{ ...app, worktreeInstanceId: 'inst-9' }])
    await expect(catalog.pairedWorktreeIdResolved(runtimeHostId, 'inst-other')).resolves.toBeNull()
    await expect(catalog.pairedWorktreeIdResolved('local', 'inst-9')).resolves.toBeNull()
  })

  it('TC-002-6 正常：索引为空时插件调用仍能拿到原始 id（一次有界刷新后）', async () => {
    const refresh = vi.fn(async () => undefined)
    const catalog = catalogWithRefresh([{ ...app, worktreeInstanceId: 'inst-9' }], refresh)
    // No workspaceContext ran: the index is cold, exactly what a plugin call can meet.
    await expect(catalog.pairedWorktreeIdResolved(runtimeHostId, 'inst-9')).resolves.toBe(
      app.worktreeId
    )
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('TC-002-7 异常：服务器确实没有该实例时回答 null，并在一段时间内不再刷新', async () => {
    const refresh = vi.fn(async () => undefined)
    const catalog = catalogWithRefresh([{ ...app, worktreeInstanceId: 'inst-9' }], refresh)

    await expect(catalog.pairedWorktreeIdResolved(runtimeHostId, 'inst-other')).resolves.toBeNull()
    await expect(catalog.pairedWorktreeIdResolved(runtimeHostId, 'inst-other')).resolves.toBeNull()
    // The second miss joins the throttle instead of fetching again.
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('TC-002-8 边界：非 runtime 主机不刷新也不回答', async () => {
    const refresh = vi.fn(async () => undefined)
    const catalog = catalogWithRefresh([{ ...app, worktreeInstanceId: 'inst-9' }], refresh)

    await expect(catalog.pairedWorktreeIdResolved('local', 'inst-9')).resolves.toBeNull()
    expect(refresh).not.toHaveBeenCalled()
  })
})
