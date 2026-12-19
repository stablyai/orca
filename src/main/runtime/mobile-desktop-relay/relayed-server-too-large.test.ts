// A relayed server whose rows outgrew one reply builds its whole list per read and still sends none, so the
// desktop reads it once per epoch: a notice never reads it again, only a new epoch or a phone's retry.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import { WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import {
  parseRemoteRuntimeRpcFrame,
  REMOTE_RUNTIME_REPLY_JSON_STRUCTURE_LIMITS
} from '../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from './mobile-relay-host-catalog'
import {
  RELAYED_ROWS_REUSE_MS,
  type MobileRelayAsleepRuntimesLookup
} from './mobile-relay-host-catalog-options'
import { describeRelayHost, relayHostFence } from './mobile-relay-host-descriptions'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'

type WatchCallbacks = Parameters<MobileDesktopRelayHosts['watchChanges']>[2]
type Answer = 'rows' | 'too-large' | 'too-large-in-parts' | 'invalid-frame' | 'malformed-frame'

const ROWS = [{ worktreeId: 'repo::/wt', repoId: 'repo', agents: [{ state: 'idle' }] }]
// A well-formed reply with more JSON structure than the reader admits: each array item adds a token.
const OVER_STRUCTURE_LIMIT = `{"id":"call","ok":true,"result":{"worktrees":[${'0,'.repeat(
  REMOTE_RUNTIME_REPLY_JSON_STRUCTURE_LIMITS.structuralTokens + 1
)}0]}}`

function frameError(frame: string): Error {
  const parsed = parseRemoteRuntimeRpcFrame(frame)
  if (parsed.type !== 'error') {
    throw new Error('expected the reader to reject the frame')
  }
  return parsed.error
}

function relayedServer(
  first: Answer,
  options?: { asleepRuntimesFor?: MobileRelayAsleepRuntimesLookup }
) {
  let answer = first
  let runtimeId = 'rt-1'
  let capabilities: string[] = [WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY]
  let upgradeMidRead = false
  let holdNext = false
  const upgrade = () => {
    capabilities = [...capabilities, 'runtime.newer.v1']
  }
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
  const held: ((value: unknown) => void)[] = []
  const call = vi.fn(async () => {
    if (holdNext) {
      holdNext = false
      return new Promise((resolve) => held.push(resolve))
    }
    if (upgradeMidRead) {
      upgradeMidRead = false
      upgrade()
    }
    if (answer === 'invalid-frame' || answer === 'malformed-frame') {
      // What the desktop's reader rejects every call on the link with: a reply past its JSON structure
      // limit, or any unrelated bad frame.
      throw frameError(answer === 'invalid-frame' ? OVER_STRUCTURE_LIMIT : '{"id":')
    }
    if (answer === 'too-large-in-parts') {
      return {
        id: 'call',
        ok: false as const,
        error: {
          code: 'reply_in_parts',
          message: 'read in parts',
          data: { replyId: 'staged-1', length: 33 * 1024 * 1024 }
        },
        _meta: { runtimeId }
      }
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
    onStatusChanged: () => () => {},
    onEnvironmentRetired: () => () => {}
  } as unknown as MobileDesktopRelayHosts
  const serverRows = new OnDemandServerWorktreeRows(hosts)
  const catalog = new MobileRelayHostCatalog({
    hosts,
    serverRows,
    hostLabelOverrides: () => new Map(),
    getWorkspaceSession: () => null,
    asleepRuntimesFor: options?.asleepRuntimesFor
  })
  const changed = vi.fn()
  catalog.publishRowChanges(changed)
  const phone = { connectionId: 'phone-1', onClose: () => {} }
  // A Home read after a row notice: a snapshot poll, after the reuse window so nothing is shared.
  const noticeRead = async (options: { retryTooLarge?: true } = {}) => {
    watches.at(-1)?.onRowsChanged?.()
    vi.advanceTimersByTime(RELAYED_ROWS_REUSE_MS + 1)
    return catalog.worktrees('runtime:env-1', phone, { coarseActivity: true, ...options })
  }
  return {
    call,
    changed,
    noticeRead,
    serverRows,
    listing,
    readyWatch: () => watches.at(-1)?.onChange?.({ catalog: false }),
    rowsChanged: () => watches.at(-1)?.onRowsChanged?.(),
    holdNextRead: () => {
      holdNext = true
    },
    releaseHeldRead: () =>
      held.shift()?.({ id: 'call', ok: true, result: { worktrees: ROWS }, _meta: { runtimeId } }),
    retryNow: () =>
      catalog.worktrees('runtime:env-1', phone, { coarseActivity: true, retryTooLarge: true }),
    answer: (next: Answer) => {
      answer = next
    },
    restart: () => {
      runtimeId = 'rt-2'
    },
    upgrade,
    upgradeDuringNextRead: () => {
      upgradeMidRead = true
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

  it('makes one server read for 10 notices when the server refuses the reply for size', async () => {
    const server = relayedServer('too-large')
    for (let notice = 0; notice < 10; notice += 1) {
      expect(await server.noticeRead()).toEqual({ worktrees: null, tooLarge: true })
    }
    expect(server.call).toHaveBeenCalledTimes(1)
  })

  // The reader fails every call on the link for one such frame, so a second read confirms it was this one.
  it('makes two server reads for 10 notices when the reader refuses the reply past its JSON limit', async () => {
    const server = relayedServer('invalid-frame')
    expect(await server.noticeRead()).toEqual({ worktrees: null })
    for (let notice = 1; notice < 10; notice += 1) {
      expect(await server.noticeRead()).toEqual({ worktrees: null, tooLarge: true })
    }
    expect(server.call).toHaveBeenCalledTimes(2)
  })

  it('keeps reading and listing a server whose one call failed with another reply past the JSON limit', async () => {
    const server = relayedServer('rows')
    await server.noticeRead()
    server.answer('invalid-frame')
    expect((await server.noticeRead()).worktrees).toHaveLength(1)
    server.answer('rows')
    expect((await server.noticeRead()).worktrees).toHaveLength(1)
    server.answer('invalid-frame')
    expect((await server.noticeRead()).worktrees).toHaveLength(1)
    expect(server.call).toHaveBeenCalledTimes(4)
  })

  it('keeps a newer epoch’s too-large mark over rows from a read sent before it', async () => {
    const server = relayedServer('too-large')
    server.holdNextRead()
    const older = server.serverRows.refresh('env-1', undefined, 'coarse')
    while (server.call.mock.calls.length === 0) {
      await Promise.resolve()
    }
    server.upgrade()
    // Reads of one server go one at a time: the newer read is sent once the held one lands.
    const newer = server.serverRows.refresh('env-1', undefined, 'exact')
    server.releaseHeldRead()
    await Promise.all([older, newer])
    expect(server.serverRows.tooLarge('env-1', server.listing())).toBe(true)
    const host = describeRelayHost(server.listing(), 'env-1')!
    expect(server.serverRows.rows('env-1', relayHostFence(host.identity), 'coarse')).toBeNull()
  })

  it('keeps reading a server whose call failed on an unrelated bad frame', async () => {
    const server = relayedServer('malformed-frame')
    for (let notice = 0; notice < 3; notice += 1) {
      expect(await server.noticeRead()).toEqual({ worktrees: null })
    }
    expect(server.call).toHaveBeenCalledTimes(3)
  })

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

  it('reads a marked server on a retry at once, with no notice and inside the reuse window', async () => {
    const server = relayedServer('rows')
    await server.noticeRead()
    server.answer('too-large')
    await server.noticeRead()
    expect(server.call).toHaveBeenCalledTimes(2)
    expect(await server.retryNow()).toEqual({ worktrees: null, tooLarge: true })
    expect(server.call).toHaveBeenCalledTimes(3)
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

  it('reads again when the server changed epoch while its too-large read was out', async () => {
    const server = relayedServer('too-large')
    server.upgradeDuringNextRead()
    await server.noticeRead()
    await server.noticeRead()
    expect(server.call).toHaveBeenCalledTimes(2)
    await server.noticeRead()
    expect(server.call).toHaveBeenCalledTimes(2)
  })

  it('keeps rows it holds when a too-large reply comes from an epoch that has since changed', async () => {
    const server = relayedServer('rows')
    expect((await server.noticeRead()).worktrees).toHaveLength(1)
    server.answer('too-large')
    server.upgradeDuringNextRead()
    expect((await server.noticeRead()).worktrees).toHaveLength(1)
  })

  it('stops listing rows it held from before the server outgrew one reply', async () => {
    const server = relayedServer('rows')
    expect((await server.noticeRead()).worktrees).toHaveLength(1)
    server.answer('too-large')
    expect(await server.noticeRead()).toEqual({ worktrees: null, tooLarge: true })
  })

  it('keeps tooLarge marked during a deferred retry inside a floor until the retry succeeds', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const server = relayedServer('too-large-in-parts')
    expect(await server.noticeRead()).toEqual({ worktrees: null, tooLarge: true })
    expect(server.serverRows.reads.deferred('env-1')).toBe(true)

    // Retry while floor is active must keep tooLarge: true until the deferred fetch finishes.
    server.answer('rows')
    expect(await server.retryNow()).toEqual({ worktrees: null, tooLarge: true })
    expect(server.call).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.call).toHaveBeenCalledTimes(2)
    expect((await server.noticeRead()).worktrees).toHaveLength(1)
  })

  it('joins an in-flight retryTooLarge when a row notice arrives instead of announcing stale tooLarge', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const server = relayedServer('too-large-in-parts')
    expect(await server.noticeRead()).toEqual({ worktrees: null, tooLarge: true })
    server.readyWatch()
    // Flush the opening ready notice without running a new RPC (marked tooLarge, no active retry).
    await vi.advanceTimersByTimeAsync(600)
    server.changed.mockClear()
    expect(await server.serverRows.refresh('env-1', undefined, 'coarse')).toBeUndefined()
    expect(server.call).toHaveBeenCalledTimes(1)

    // Start a deferred retryTooLarge inside the active floor, then emit a row notice while it is in flight.
    server.holdNextRead()
    expect(await server.retryNow()).toEqual({ worktrees: null, tooLarge: true })
    server.rowsChanged()
    await vi.advanceTimersByTimeAsync(600)
    // floorNoticeGate must join the active retry rather than returning undefined and announcing stale tooLarge.
    expect(server.changed).not.toHaveBeenCalled()
    expect(server.call).toHaveBeenCalledTimes(1)

    // Advance past the floor so the held retry RPC dispatches, still in flight -> still no premature notice.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(server.call).toHaveBeenCalledTimes(2)
    expect(server.changed).not.toHaveBeenCalled()

    // Once the retry resolves with rows, announcement fires after rows commit.
    server.releaseHeldRead()
    await vi.advanceTimersByTimeAsync(0)
    expect(server.changed).toHaveBeenCalledTimes(1)
    const host = describeRelayHost(server.listing(), 'env-1')!
    expect(server.serverRows.rows('env-1', relayHostFence(host.identity), 'coarse')).toHaveLength(1)
  })

  it('still lists asleep recipe rows from the VM record when a prior reply was too large', async () => {
    const server = relayedServer('too-large', {
      asleepRuntimesFor: () => [
        {
          runtimeEnvironmentId: 'env-1',
          workspaceId: 'repo::/wt',
          workspaceName: 'payments',
          repoId: 'repo',
          recipeId: 'linux-box',
          status: 'suspended'
        }
      ]
    })
    const result = await server.noticeRead()
    // Keep tooLarge so the phone does not treat fallback rows as a successful live listing.
    expect(result.tooLarge).toBe(true)
    expect(result.worktrees).toEqual([
      expect.objectContaining({
        worktreeId: 'repo::/wt',
        displayName: 'payments',
        path: '',
        status: 'inactive',
        isActive: false
      })
    ])
  })
})
