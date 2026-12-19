import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import { WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { RUNTIME_RPC_STAGED_REPLY_PART_CHARS } from '../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { RpcRequest } from '../rpc/core'
import { errorResponse, successResponse } from '../rpc/responses/rpc-response'
import { limitRuntimeRpcReplySize } from '../rpc/server/runtime-rpc-reply-size-limit'
import { RuntimeRpcStagedReplies } from '../rpc/server/runtime-rpc-staged-replies'
import { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type {
  MobileDesktopRelayCallOptions,
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog } from './mobile-relay-host-catalog'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'
import type { ServerCall } from './server-reads-in-parts'

const META = { runtimeId: 'rt-1' }
type WatchCallbacks = Parameters<MobileDesktopRelayHosts['watchChanges']>[2]

const BIG_ROWS = Array.from({ length: 1_100 }, (_, i) => ({
  worktreeId: `repo::/wt-${i}`,
  repoId: 'repo',
  preview: 'x'.repeat(4_000),
  agents: []
}))
const BIG_PARTS = Math.ceil(
  JSON.stringify(successResponse('r', META, { worktrees: BIG_ROWS, snapshotId: 's1' })).length /
    RUNTIME_RPC_STAGED_REPLY_PART_CHARS
)
const FLOOR_MS = 2_000 * BIG_PARTS * 0.8

function stagingServer(snapshotId = 's1') {
  const staged = new RuntimeRpcStagedReplies(() => 'rt-1')
  const methods: string[] = []
  const call = vi.fn<ServerCall>(async (method, params) => {
    methods.push(method)
    const request: RpcRequest = { id: `r${methods.length}`, authToken: '', method, params }
    let text = ''
    const reply = (response: string): void => {
      text = response
    }
    const admitted = staged.admit(request, JSON.stringify(request), 'desktop-1', reply)
    if (admitted) {
      limitRuntimeRpcReplySize(
        admitted.request.id,
        reply,
        (id, code, message) => errorResponse(id, META, code, message),
        admitted.stager(undefined, false, undefined, { readyState: 1 })
      )(
        JSON.stringify(
          successResponse(admitted.request.id, META, { worktrees: BIG_ROWS, snapshotId })
        )
      )
    }
    return JSON.parse(text)
  })
  return { call, methods }
}

function relayHarness(options?: {
  call?: ServerCall
  list?: () => MobileDesktopRelayListing | Promise<MobileDesktopRelayListing>
  useProducer?: boolean
}) {
  const server = stagingServer()
  const watchCallbacks: WatchCallbacks[] = []
  let watchCurrent = true
  let readyOnWatch = false
  const closers = new Map<string, () => void>()
  const status = {
    capabilities: [WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY],
    runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
    minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and rows read only these.
  const defaultListing = {
    environments: [{ id: 'env-1', name: 'Box', pairingRevision: 1, runtimeId: 'rt-1' }],
    statusByEnvironmentId: new Map([['env-1', { status, checkedAt: 1 }]]),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  } as unknown as MobileDesktopRelayListing
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and rows read only these.
  const hosts = {
    list: () => (options?.list ? options.list() : defaultListing),
    call: (_h: unknown, method: string, params: unknown, opts?: MobileDesktopRelayCallOptions) =>
      (options?.call ?? server.call)(method, params, opts),
    watchChanges: (_h: unknown, _e: unknown, callbacks: WatchCallbacks) => {
      watchCallbacks.push(callbacks)
      if (readyOnWatch) {
        callbacks.onChange({ catalog: false })
      }
      return { close: () => {}, current: () => watchCurrent }
    },
    onStatusChanged: () => () => {},
    onEnvironmentRetired: () => () => {}
  } as unknown as MobileDesktopRelayHosts
  const serverRows = options?.useProducer
    ? new PairedServerRowsProducer({ hasDemand: () => true, hostLabelOverrides: () => new Map() })
    : new OnDemandServerWorktreeRows(hosts)
  if (serverRows instanceof PairedServerRowsProducer) {
    serverRows.attach(hosts)
  }
  const catalog = new MobileRelayHostCatalog({
    hosts,
    serverRows,
    hostLabelOverrides: () => new Map(),
    getWorkspaceSession: () => null
  })
  const changed = vi.fn()
  catalog.publishRowChanges(changed)
  const phone = (id: string) => ({
    connectionId: id,
    onClose: (release: () => void) => closers.set(id, release)
  })
  const read = (id: string, coarse = true) =>
    catalog.worktrees('runtime:env-1', phone(id), coarse ? { coarseActivity: true } : undefined)
  return {
    server,
    serverRows,
    catalog,
    changed,
    defaultListing,
    read,
    readyWatch: () => watchCallbacks.at(-1)?.onChange?.({ catalog: false }),
    rowsChanged: () => watchCallbacks.at(-1)?.onRowsChanged?.(),
    producerChange: () => watchCallbacks[0]?.onChange?.({ catalog: false }),
    closePhone: (id: string) => closers.get(id)?.(),
    watchesOpenReady: () => {
      readyOnWatch = true
    },
    watchReturns: () => {
      watchCurrent = true
    },
    dropWatch: () => {
      watchCurrent = false
      watchCallbacks.at(-1)?.onClose?.()
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.spyOn(Math, 'random').mockReturnValue(0)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('deferred and slow relayed row reads', () => {
  it('deduplicates announcements across k >= 2 readers and floorNoticeGate in both orderings', async () => {
    const h = relayHarness()
    await h.read('p1')
    h.readyWatch()
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 600)
    h.changed.mockClear()

    await vi.advanceTimersByTimeAsync(6_500)
    await Promise.all([h.read('p1'), h.read('p2'), h.read('p3')])
    await vi.advanceTimersByTimeAsync(FLOOR_MS)
    expect(h.changed).toHaveBeenCalledTimes(1)

    h.changed.mockClear()
    await vi.advanceTimersByTimeAsync(6_500)
    await h.read('p1')
    h.rowsChanged()
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 600)
    expect(h.changed).toHaveBeenCalledTimes(1)

    h.changed.mockClear()
    await vi.advanceTimersByTimeAsync(6_500)
    h.rowsChanged()
    await vi.advanceTimersByTimeAsync(600)
    await h.read('p2')
    await vi.advanceTimersByTimeAsync(FLOOR_MS)
    expect(h.changed).toHaveBeenCalledTimes(1)
  })

  it('signals a phone that reconnects during a gate opened for a phone that left', async () => {
    const h = relayHarness()
    await h.read('p1')
    h.readyWatch()
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 600)
    h.changed.mockClear()

    // A's notice lands inside the floor: the gate holds it for the read after the floor.
    h.rowsChanged()
    await vi.advanceTimersByTimeAsync(600)
    h.closePhone('p1')
    // B opens the same mode with a watch already ready, so no ready notice stands in for the gate's.
    h.watchesOpenReady()
    await h.read('p2')
    await vi.advanceTimersByTimeAsync(FLOOR_MS)
    expect(h.changed).toHaveBeenCalledTimes(1)

    const calls = h.server.methods.length
    await h.read('p2')
    await vi.advanceTimersByTimeAsync(FLOOR_MS)
    expect(h.server.methods).toHaveLength(calls)
  })

  it('signals a late read once its reopened watch is ready by the time the read lands', async () => {
    const h = relayHarness()
    await h.read('p1')
    h.readyWatch()
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 600)
    await vi.advanceTimersByTimeAsync(6_500)
    h.changed.mockClear()

    h.dropWatch()
    h.watchReturns()
    // This read reopens the watch, not yet ready; the one early-read ready notice is already spent.
    await h.read('p1')
    h.readyWatch()
    expect(h.changed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(FLOOR_MS)
    expect(h.changed).toHaveBeenCalledTimes(1)
  })

  it('does not announce deferred refreshes while watch is unready or dropped', async () => {
    const h = relayHarness()
    await h.read('p1')
    await h.read('p1')
    await vi.advanceTimersByTimeAsync(FLOOR_MS)
    expect(h.changed).not.toHaveBeenCalled()

    h.readyWatch()
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 600)
    h.changed.mockClear()
    await vi.advanceTimersByTimeAsync(6_500)
    await h.read('p1')
    h.dropWatch()
    await vi.advanceTimersByTimeAsync(FLOOR_MS)
    expect(h.changed).not.toHaveBeenCalled()
  })

  it('waits for recursive snapshot fallback and suspended hosts.list() before announcing', async () => {
    const base = stagingServer('s1')
    let callCount = 0
    let holdList = (): void => {}
    let suspendNextList = false
    const call: ServerCall = async (method, params, options) => {
      if (method === 'rpc.callInParts' && ++callCount === 3) {
        return {
          id: 'r',
          ok: true,
          result: { snapshotId: 's2', baseSnapshotId: 'wrong', rowsFromBase: [] },
          _meta: META
        }
      }
      return base.call(method, params, options)
    }
    const h = relayHarness({
      call,
      list: () => {
        if (!suspendNextList) {
          return h.defaultListing
        }
        suspendNextList = false
        return new Promise((resolve) => {
          holdList = () => resolve(h.defaultListing)
        })
      }
    })
    await h.read('p1')
    h.readyWatch()
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 600)
    h.changed.mockClear()

    await vi.advanceTimersByTimeAsync(6_500)
    await h.read('p1')
    suspendNextList = true
    await vi.advanceTimersByTimeAsync(FLOOR_MS * 2)
    expect(h.changed).not.toHaveBeenCalled()
    holdList()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.changed).toHaveBeenCalledTimes(1)
  })

  it('reuses >5 s non-deferred and >3 s multi-part reads across a phone 3 s floor with 0 extra reads', async () => {
    let smallCalls = 0
    const slowSmall: ServerCall = async () => {
      smallCalls += 1
      // ast-grep-ignore: test-no-real-time-wait -- fake timers drive transfer delay
      await new Promise((resolve) => setTimeout(resolve, 5_050))
      return {
        id: 'r',
        ok: true,
        result: { worktrees: [{ worktreeId: 'repo::/wt', repoId: 'repo', agents: [] }] },
        _meta: META
      }
    }
    const hSmall = relayHarness({ call: slowSmall })
    const first = hSmall.read('p1')
    await vi.advanceTimersByTimeAsync(5_050)
    await first
    hSmall.readyWatch()
    await vi.advanceTimersByTimeAsync(7_000)
    hSmall.changed.mockClear()

    const slowRead = hSmall.read('p1')
    await vi.advanceTimersByTimeAsync(5_000)
    await slowRead
    expect(hSmall.changed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(50)
    expect(hSmall.changed).toHaveBeenCalledTimes(1)
    expect(smallCalls).toBe(2)
    await vi.advanceTimersByTimeAsync(3_050)
    expect((await hSmall.read('p1')).worktrees).toHaveLength(1)
    expect(smallCalls).toBe(2)

    const base = stagingServer()
    const slowMulti: ServerCall = async (method, params, options) => {
      if (method === 'rpc.callInParts') {
        // ast-grep-ignore: test-no-real-time-wait -- fake timers drive transfer delay
        await new Promise((resolve) => setTimeout(resolve, 4_000))
      }
      return base.call(method, params, options)
    }
    const hMulti = relayHarness({ call: slowMulti })
    const initial = hMulti.read('p1', false)
    await vi.advanceTimersByTimeAsync(4_000)
    await initial
    hMulti.readyWatch()
    // Let ready-gate read land at t = 16 s and acknowledge it before the 15 s unacked release timer.
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 4_500)
    await hMulti.read('p1', false)
    // Wait out the remaining floor (t = 24 s) so `second` starts a fresh 4 s transfer with watch alive.
    await vi.advanceTimersByTimeAsync(FLOOR_MS)
    const callsBefore = base.methods.filter((m) => m === 'rpc.callInParts').length
    const second = hMulti.read('p1', false)
    await vi.advanceTimersByTimeAsync(4_000)
    await second
    expect(base.methods.filter((m) => m === 'rpc.callInParts')).toHaveLength(callsBefore + 1)
    // 2.5 s after receipt is 6.5 s after sentAt (> 6 s) but < 6 s after receivedAt: reused, 0 queued reads.
    await vi.advanceTimersByTimeAsync(2_500)
    await hMulti.read('p1', false)
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 4_500)
    expect(base.methods.filter((m) => m === 'rpc.callInParts')).toHaveLength(callsBefore + 1)

    // Mid-transfer change sets quietSince > sentAt: even 100 ms after receipt, read queues a trailing floor read.
    const third = hMulti.read('p1', false)
    await vi.advanceTimersByTimeAsync(2_000)
    hMulti.rowsChanged()
    await vi.advanceTimersByTimeAsync(2_000)
    await third
    await vi.advanceTimersByTimeAsync(100)
    await hMulti.read('p1', false)
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 4_500)
    expect(base.methods.filter((m) => m === 'rpc.callInParts')).toHaveLength(callsBefore + 3)
  })

  it('guards PairedServerRowsProducer post-commit release on failed iteration and deduplicates mixed modes', async () => {
    const base = stagingServer()
    let attempts = 0
    const flaky: ServerCall = async (method, params, options) => {
      if (method === 'rpc.callInParts' && ++attempts === 3) {
        throw new Error('transient')
      }
      return base.call(method, params, options)
    }
    const h = relayHarness({ call: flaky, useProducer: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: useProducer constructs PairedServerRowsProducer.
    await (h.serverRows as PairedServerRowsProducer).sync()
    await h.read('p1')
    h.readyWatch()
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 600)
    h.changed.mockClear()

    await vi.advanceTimersByTimeAsync(6_500)
    await Promise.all([h.read('p1'), h.read('p2', false)])
    h.producerChange()
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 10)
    expect(attempts).toBe(3)
    expect(h.changed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(FLOOR_MS)
    expect(attempts).toBe(4)
    expect(h.changed).toHaveBeenCalledTimes(1)
  })

  it('sends a held notice once the producer stores rows, though its refresh loop keeps going', async () => {
    const h = relayHarness({ useProducer: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: useProducer constructs PairedServerRowsProducer.
    await (h.serverRows as PairedServerRowsProducer).sync()
    await h.read('p1')
    h.readyWatch()
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 600)
    h.changed.mockClear()

    h.rowsChanged()
    await vi.advanceTimersByTimeAsync(600)
    // The sidebar hears another change during the fetch, so its loop reads once more after this one.
    h.producerChange()
    const calls = h.server.methods.length
    await vi.advanceTimersByTimeAsync(FLOOR_MS)
    expect(h.changed).toHaveBeenCalledTimes(1)
    expect(h.server.methods.length).toBeGreaterThan(calls)
    const stored = h.server.methods.length
    await vi.advanceTimersByTimeAsync(FLOOR_MS + 600)
    expect(h.server.methods.length).toBeGreaterThan(stored)
    expect(h.changed).toHaveBeenCalledTimes(1)
  })
})
