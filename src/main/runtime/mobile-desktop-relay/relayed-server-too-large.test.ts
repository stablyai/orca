// A relayed server whose rows outgrew one reply builds its whole list per read and still sends none, so the
// desktop reads it once per epoch: a notice never reads it again, only a new epoch or a phone's retry.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import { WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog, RELAYED_ROWS_REUSE_MS } from './mobile-relay-host-catalog'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'

type WatchCallbacks = Parameters<MobileDesktopRelayHosts['watchChanges']>[2]
type Answer = 'rows' | 'too-large' | 'invalid-frame'

const ROWS = [{ worktreeId: 'repo::/wt', repoId: 'repo', agents: [{ state: 'idle' }] }]

function relayedServer(first: Answer) {
  let answer = first
  let runtimeId = 'rt-1'
  let capabilities: string[] = [WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY]
  const listing = (): MobileDesktopRelayListing => ({
    environments: [{ id: 'env-1', name: 'Build box', pairingRevision: 1, runtimeId }],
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
  })
  const call = vi.fn(async () => {
    if (answer === 'invalid-frame') {
      // What the desktop's reader throws for a reply past its JSON structure limit.
      throw new RemoteRuntimeClientError(
        'invalid_runtime_response',
        'Remote Orca runtime returned an invalid response frame.'
      )
    }
    return answer === 'rows'
      ? { id: 'call', ok: true as const, result: { worktrees: ROWS }, _meta: { runtimeId } }
      : {
          id: 'call',
          ok: false as const,
          error: { code: 'reply_too_large', message: 'The result (4.6 MB) is larger than 4.0 MB.' },
          _meta: { runtimeId }
        }
  })
  const watches: WatchCallbacks[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog reads only these.
  const hosts = {
    list: () => listing(),
    call,
    watchChanges: (_host: unknown, _expected: unknown, callbacks: WatchCallbacks) => {
      watches.push(callbacks)
      return { close: () => {}, current: () => true }
    },
    onStatusChanged: () => () => {}
  } as unknown as MobileDesktopRelayHosts
  const catalog = new MobileRelayHostCatalog({
    hosts,
    serverRows: new OnDemandServerWorktreeRows(hosts),
    hostLabelOverrides: () => new Map(),
    getWorkspaceSession: () => null
  })
  catalog.publishRowChanges(() => {})
  const phone = { connectionId: 'phone-1', onClose: () => {} }
  // A Home read after a row notice: a snapshot poll, after the reuse window so nothing is shared.
  const noticeRead = async (options: { retryTooLarge?: true } = {}) => {
    watches.at(-1)?.onRowsChanged?.()
    vi.advanceTimersByTime(RELAYED_ROWS_REUSE_MS + 1)
    return catalog.worktrees('runtime:env-1', phone, { coarseActivity: true, ...options })
  }
  return {
    call,
    noticeRead,
    answer: (next: Answer) => {
      answer = next
    },
    restart: () => {
      runtimeId = 'rt-2'
    },
    upgrade: () => {
      capabilities = [...capabilities, 'runtime.newer.v1']
    }
  }
}

describe('a relayed server too large for one reply', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(['too-large', 'invalid-frame'] as const)(
    'makes at most one server read for 10 notices (%s)',
    async (answer) => {
      const server = relayedServer(answer)
      for (let notice = 0; notice < 10; notice += 1) {
        expect(await server.noticeRead()).toEqual({ worktrees: null, tooLarge: true })
      }
      expect(server.call).toHaveBeenCalledTimes(1)
    }
  )

  it('reads once more for a phone retry, and lists rows again once they fit', async () => {
    const server = relayedServer('too-large')
    await server.noticeRead()
    expect(await server.noticeRead({ retryTooLarge: true })).toEqual({
      worktrees: null,
      tooLarge: true
    })
    expect(server.call).toHaveBeenCalledTimes(2)
    server.answer('rows')
    await server.noticeRead()
    expect(server.call).toHaveBeenCalledTimes(2)
    expect((await server.noticeRead({ retryTooLarge: true })).worktrees).toHaveLength(1)
    expect(server.call).toHaveBeenCalledTimes(3)
    // Fitting again clears the mark, so later notices read as usual.
    await server.noticeRead()
    expect(server.call).toHaveBeenCalledTimes(4)
  })

  it.each(['restart', 'upgrade'] as const)('reads again after a %s', async (change) => {
    const server = relayedServer('too-large')
    await server.noticeRead()
    await server.noticeRead()
    expect(server.call).toHaveBeenCalledTimes(1)
    server[change]()
    expect(await server.noticeRead()).toEqual({ worktrees: null, tooLarge: true })
    expect(server.call).toHaveBeenCalledTimes(2)
    await server.noticeRead()
    expect(server.call).toHaveBeenCalledTimes(2)
  })

  it('stops listing rows it held from before the server outgrew one reply', async () => {
    const server = relayedServer('rows')
    expect((await server.noticeRead()).worktrees).toHaveLength(1)
    server.answer('too-large')
    expect(await server.noticeRead()).toEqual({ worktrees: null, tooLarge: true })
  })
})
