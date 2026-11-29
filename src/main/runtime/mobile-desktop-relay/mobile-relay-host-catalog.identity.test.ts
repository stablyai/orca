import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog, type ServerWorktreeRows } from './mobile-relay-host-catalog'

const environmentId = 'env-1'
const runtimeHostId = toRuntimeExecutionHostId(environmentId)

function listing(): MobileDesktopRelayListing {
  return {
    environments: [{ id: environmentId, name: 'Server', pairingRevision: 3, runtimeId: 'rt-1' }],
    statusByEnvironmentId: new Map(),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  }
}

function catalogWith(rows: MobileRelayServerWorktreeRow[]): MobileRelayHostCatalog {
  const hosts = {
    list: async () => listing()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog reads only these hooks.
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
    const catalog = catalogWith([{ ...app, worktreeInstanceId: 'inst-9' }])
    expect(catalog.pairedWorktreeId(runtimeHostId, 'inst-9')).toBeNull()
    await catalog.workspaceContext(runtimeHostId, app.worktreeId)
    expect(catalog.pairedWorktreeId(runtimeHostId, 'inst-9')).toBe(app.worktreeId)
  })

  it('TC-002-5 边界：instanceId 未命中或非 runtime 主机时回答 null', async () => {
    const catalog = catalogWith([{ ...app, worktreeInstanceId: 'inst-9' }])
    await catalog.workspaceContext(runtimeHostId, app.worktreeId)
    expect(catalog.pairedWorktreeId(runtimeHostId, 'inst-other')).toBeNull()
    expect(catalog.pairedWorktreeId('local', 'inst-9')).toBeNull()
  })
})
