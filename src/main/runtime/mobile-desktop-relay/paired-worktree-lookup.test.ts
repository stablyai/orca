import { describe, expect, it, vi } from 'vitest'
import type { MobileRelayServerWorktreeRow } from '../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import type { ServerWorktreeRows } from './mobile-relay-host-catalog'
import { relayHostFence } from './mobile-relay-host-descriptions'
import { PairedWorktreeIndex } from './paired-worktree-index'
import { resolvePairedWorktreeId, type PairedWorktreeLookupDeps } from './paired-worktree-lookup'

const environmentId = 'env-1'
const identity = { pairingRevision: 3, runtimeId: 'rt-1' }
const fence = relayHostFence(identity)

function listing(): MobileDesktopRelayListing {
  return {
    environments: [{ id: environmentId, name: 'Server', pairingRevision: 3, runtimeId: 'rt-1' }],
    // A reachable server: a miss may refresh it.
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

/** A row as the server lists it, carrying only the fields this lookup reads. */
function row(worktreeId: string, worktreeInstanceId: string): MobileRelayServerWorktreeRow {
  return { hostId: `runtime:${environmentId}`, worktreeId, worktreeInstanceId }
}

/** Lookup deps whose server rows are whatever `rows` answers right now, after a confirmed refresh. */
function depsWith(
  rows: () => readonly MobileRelayServerWorktreeRow[] | null,
  index = new PairedWorktreeIndex()
): PairedWorktreeLookupDeps {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only list().
  const hosts = { list: async () => listing() } as unknown as MobileDesktopRelayHosts
  const serverRows: ServerWorktreeRows = {
    sync: async () => {},
    // These tests drive the paired lookup path, not the relayed-row reuse window.
    sentAt: () => null,
    refresh: async () => ({ published: true, listing: listing() }),
    rows: (environment, rowFence) =>
      environment === environmentId && rowFence === fence ? rows() : null
  }
  return { hosts, serverRows, worktreeIndex: index, missFetchedAt: new Map() }
}

describe('resolvePairedWorktreeId', () => {
  it('TC-002-12 边界：刷新后已被替换的实例不再命中旧 checkout', async () => {
    const index = new PairedWorktreeIndex()
    // The desktop once read instance A at this checkout...
    index.note(environmentId, fence, [row('repo::/old', 'inst-A')])
    // ...and the server now lists the same workspace under instance B.
    const deps = depsWith(() => [row('repo::/new', 'inst-B')], index)

    await expect(resolvePairedWorktreeId(deps, environmentId, 'inst-A')).resolves.toBeNull()
    await expect(resolvePairedWorktreeId(deps, environmentId, 'inst-B')).resolves.toEqual({
      worktreeId: 'repo::/new',
      pairingRevision: 3
    })
  })

  it('TC-002-13 正常：解析结果带上读取该行时的配对修订', async () => {
    const deps = depsWith(() => [row('repo::/app', 'inst-9')])

    await expect(resolvePairedWorktreeId(deps, environmentId, 'inst-9')).resolves.toEqual({
      worktreeId: 'repo::/app',
      pairingRevision: 3
    })
  })

  it('TC-002-14 异常：服务器没有该实例时回答 null', async () => {
    const deps = depsWith(() => [])

    await expect(resolvePairedWorktreeId(deps, environmentId, 'inst-missing')).resolves.toBeNull()
  })

  it('TC-002-15 异常：缓存行未经本次刷新确认时，被服务器替换的实例不命中旧 checkout', async () => {
    let current: MobileRelayServerWorktreeRow[] = [row('repo::/w', 'inst-old')]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only list().
    const hosts = { list: async () => listing() } as unknown as MobileDesktopRelayHosts
    const serverRows: ServerWorktreeRows = {
      sync: async () => {},
      // These tests drive the paired lookup path, not the relayed-row reuse window.
      sentAt: () => null,
      refresh: async () => {
        current = [row('repo::/w', 'inst-new')]
        return { published: true, listing: listing() }
      },
      rows: (environment, rowFence) =>
        environment === environmentId && rowFence === fence ? current : null
    }
    const deps: PairedWorktreeLookupDeps = {
      hosts,
      serverRows,
      worktreeIndex: new PairedWorktreeIndex(),
      missFetchedAt: new Map()
    }

    // The desktop's cache still names the old instance; only rows the refresh confirms may route.
    await expect(resolvePairedWorktreeId(deps, environmentId, 'inst-old')).resolves.toBeNull()
    await expect(resolvePairedWorktreeId(deps, environmentId, 'inst-new')).resolves.toEqual({
      worktreeId: 'repo::/w',
      pairingRevision: 3
    })
  })

  it('TC-002-16 异常：本次刷新未成功时，缓存中的旧行不参与解析', async () => {
    const index = new PairedWorktreeIndex()
    // An earlier successful read left an old mapping behind...
    index.note(environmentId, fence, [row('repo::/w', 'inst-old')])
    const find = vi.spyOn(index, 'find')
    const note = vi.spyOn(index, 'note')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only list().
    const hosts = { list: async () => listing() } as unknown as MobileDesktopRelayHosts
    const serverRows: ServerWorktreeRows = {
      sync: async () => {},
      // These tests drive the paired lookup path, not the relayed-row reuse window.
      sentAt: () => null,
      // ...and this call's fetch failed, leaving those rows as the last successful read.
      refresh: async () => undefined,
      rows: (environment, rowFence) =>
        environment === environmentId && rowFence === fence ? [row('repo::/w', 'inst-old')] : null
    }
    const deps: PairedWorktreeLookupDeps = {
      hosts,
      serverRows,
      worktreeIndex: index,
      missFetchedAt: new Map()
    }

    await expect(resolvePairedWorktreeId(deps, environmentId, 'inst-old')).resolves.toBeNull()
    // Neither the index nor the cached rows answered for a refresh this call did not confirm.
    expect(find).not.toHaveBeenCalled()
    expect(note).not.toHaveBeenCalled()
  })

  it('TC-002-17 异常：刷新返回的配对栅栏与解析时不同时回答 null', async () => {
    const rePaired = listing()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lookup reads only list().
    const hosts = { list: async () => listing() } as unknown as MobileDesktopRelayHosts
    const serverRows: ServerWorktreeRows = {
      sync: async () => {},
      // These tests drive the paired lookup path, not the relayed-row reuse window.
      sentAt: () => null,
      // The server re-paired while the fetch ran; the refresh reports the new fence.
      refresh: async () => ({
        published: true,
        listing: {
          ...rePaired,
          environments: rePaired.environments.map((environment) => ({
            ...environment,
            pairingRevision: 4
          }))
        }
      }),
      // Rows are reachable under any fence, so only the fence check can refuse.
      rows: (environment) => (environment === environmentId ? [row('repo::/w', 'inst-9')] : null)
    }
    const deps: PairedWorktreeLookupDeps = {
      hosts,
      serverRows,
      worktreeIndex: new PairedWorktreeIndex(),
      missFetchedAt: new Map()
    }

    await expect(resolvePairedWorktreeId(deps, environmentId, 'inst-9')).resolves.toBeNull()
  })
})
