// #57993: reads of a relayed server that heard no change since the last fetch share that worktree.ps;
// a change heard after it, or the reuse window passing, fetches again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import { WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from './mobile-relay-host-catalog'
import { RELAYED_ROWS_REUSE_MS } from './mobile-relay-host-catalog-options'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'

type WatchCallbacks = Parameters<MobileDesktopRelayHosts['watchChanges']>[2]

const agents = (state: string) => [[{ state }]]

function relayedServer(capabilities: string[]) {
  let state = 'idle'
  const listing: MobileDesktopRelayListing = {
    environments: [{ id: 'env-1', name: 'Ubuntu', pairingRevision: 1, runtimeId: 'rt-1' }],
    statusByEnvironmentId: new Map([
      [
        'env-1',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: health reads only the protocol fields.
        {
          status: {
            capabilities,
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
          },
          checkedAt: 1
        } as unknown as RuntimeEnvironmentStatus
      ]
    ]),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  }
  const call = vi.fn(async () => ({
    id: 'call',
    ok: true as const,
    result: { worktrees: [{ worktreeId: 'repo::/wt', repoId: 'repo', agents: [{ state }] }] },
    _meta: { runtimeId: 'rt-1' }
  }))
  const watches: WatchCallbacks[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog reads only these.
  const hosts = {
    list: () => listing,
    call,
    watchChanges: (_host: unknown, _expected: unknown, callbacks: WatchCallbacks) => {
      watches.push(callbacks)
      return { close: () => {}, current: () => true }
    },
    onStatusChanged: () => () => {},
    onEnvironmentRetired: () => () => {}
  } as unknown as MobileDesktopRelayHosts
  const catalog = new MobileRelayHostCatalog({
    hosts,
    serverRows: new OnDemandServerWorktreeRows(hosts),
    hostLabelOverrides: () => new Map(),
    getWorkspaceSession: () => null
  })
  catalog.publishRowChanges(() => {})
  const phone = (connectionId: string) => ({ connectionId, onClose: () => {} })
  const read = async (connectionId: string) => {
    const { worktrees } = await catalog.worktrees('runtime:env-1', phone(connectionId))
    vi.advanceTimersByTime(1)
    return worktrees?.map((row) => row.agents)
  }
  const watch = () => watches.at(-1)!
  return {
    read,
    call,
    watch,
    setState: (next: string) => {
      state = next
    }
  }
}

describe('relayed server row reads', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('shares one fetch between phones until the server announces a change', async () => {
    const server = relayedServer([WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY])
    expect(await server.read('phone-1')).toEqual(agents('idle'))
    server.watch().onChange({ catalog: false })
    vi.advanceTimersByTime(1)
    // Fetched before the watch was ready, so it can't vouch for those rows yet.
    expect(await server.read('phone-1')).toEqual(agents('idle'))
    expect(server.call).toHaveBeenCalledTimes(2)
    expect(await server.read('phone-2')).toEqual(agents('idle'))
    expect(server.call).toHaveBeenCalledTimes(2)

    server.setState('working')
    server.watch().onRowsChanged?.()
    vi.advanceTimersByTime(1)
    expect(await server.read('phone-2')).toEqual(agents('working'))
    expect(await server.read('phone-1')).toEqual(agents('working'))
    expect(server.call).toHaveBeenCalledTimes(3)

    // Fields no notice covers are never held longer than one reuse window.
    vi.advanceTimersByTime(RELAYED_ROWS_REUSE_MS)
    await server.read('phone-1')
    expect(server.call).toHaveBeenCalledTimes(4)
  })

  it('fetches on every read from a server that announces no row changes', async () => {
    const server = relayedServer([])
    await server.read('phone-1')
    await server.read('phone-2')
    expect(server.call).toHaveBeenCalledTimes(2)
  })
})
