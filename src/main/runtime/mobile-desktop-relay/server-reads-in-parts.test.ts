import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assertJsonTextStructureWithinLimits,
  JsonTextStructureValidator
} from '../../../shared/json-stream/json-text-structure-limit'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../shared/remote-runtime/remote-runtime-memory-limits'
import { REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS } from '../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import { readRuntimeRpcStagedReply } from '../../../shared/remote-runtime/requests/runtime-rpc-staged-reply-read'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  RUNTIME_RPC_MAX_STAGED_REPLY_BYTES,
  RUNTIME_RPC_STAGED_REPLY_PART_CHARS
} from '../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { RpcRequest } from '../rpc/core'
import { errorResponse, successResponse } from '../rpc/responses/rpc-response'
import { limitRuntimeRpcReplySize } from '../rpc/server/runtime-rpc-reply-size-limit'
import { RuntimeRpcStagedReplies } from '../rpc/server/runtime-rpc-staged-replies'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import { WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type {
  MobileDesktopRelayCallOptions,
  MobileDesktopRelayHosts
} from './mobile-desktop-relay-hosts'
import { MobileRelayHostCatalog, type ServerWorktreeRows } from './mobile-relay-host-catalog'
import { OnDemandServerWorktreeRows } from './on-demand-server-worktree-rows'
import type { DescribedRelayHost } from './mobile-relay-host-descriptions'
import type { RelayHostRowsAnnouncer } from './mobile-relay-host-rows-announcer'
import { announceRowChanges, refreshRelayedRows } from './mobile-relay-host-rows-reads'
import { ServerReadsInParts, type ServerCall } from './server-reads-in-parts'
import { fetchServerWorktreeRows } from './server-worktree-fetch'

const META = { runtimeId: 'rt-1' }
type WatchCallbacks = Parameters<MobileDesktopRelayHosts['watchChanges']>[2]

// Shaped like measured real rows: about 3.6 KB and 234 JSON tokens each.
function workspaceRow(index: number): Record<string, unknown> {
  const id = `${String(index).padStart(8, '0')}-4a6b-4c1d-9e2f-0a1b2c3d4e5f`
  const agent = (n: number) => ({
    agent: n === 0 ? 'claude' : 'codex',
    state: 'idle',
    terminalHandle: `term_${id}_${n}`,
    paneKey: `tab-${n}:pane-${n}`,
    prompt: 'p'.repeat(150),
    lastMessage: 'm'.repeat(150),
    startedAt: 1_796_900_000_000 + n,
    updatedAt: 1_796_900_000_000 + n,
    interrupted: false,
    toolName: null,
    usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
    flags: [false, false, true]
  })
  return {
    workspaceKind: 'git',
    worktreeId: `${id}::/Users/someone/projects/repo/workspace-${index}`,
    repoId: id,
    identity: { key: `wt2:local:${id}`, executionHostId: 'local', instanceId: id },
    repo: 'repo',
    path: `/Users/someone/projects/repo/workspace-${index}`,
    branch: `someone/feature-${index}`,
    isArchived: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
    ports: [3000, 3001, 5173],
    displayName: `Workspace ${index}`,
    workspaceStatus: 'in-progress',
    sortOrder: index,
    lastActivityAt: 1_796_900_000_000 + index,
    linkedIssue: null,
    linkedPR: {
      number: index,
      state: 'open',
      title: `Change ${index}`,
      url: `https://example.test/repo/pull/${index}`,
      checks: { passed: 30, failed: 0, pending: 2 },
      reviewDecision: 'REVIEW_REQUIRED',
      isDraft: false
    },
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: '',
    isPinned: false,
    isActive: false,
    unread: false,
    liveTerminalCount: 3,
    hasAttachedPty: true,
    hasHostSidebarActivity: true,
    terminalPlatform: 'darwin',
    hostId: 'local',
    isMainWorktree: false,
    lastOutputAt: 1_796_900_000_000 + index,
    preview: 'x'.repeat(500),
    status: 'idle',
    agents: [agent(0), agent(1), agent(2)]
  }
}

const WORKTREES = Array.from({ length: 1_500 }, (_, index) => workspaceRow(index))
const REPLY_TEXT = JSON.stringify(successResponse('r', META, { worktrees: WORKTREES }))
const PARTS = Math.ceil(REPLY_TEXT.length / RUNTIME_RPC_STAGED_REPLY_PART_CHARS)

/** A server answering worktree.ps through its real reply limit and staging, seen through main's 256K-token frame wall. */
function stagingServer(staged: RuntimeRpcStagedReplies, deviceId = 'desktop-1') {
  const methods: string[] = []
  const call = vi.fn<ServerCall>(async (method, params) => {
    methods.push(method)
    const request: RpcRequest = { id: `r${methods.length}`, authToken: '', method, params }
    let text = ''
    const reply = (response: string): void => {
      text = response
    }
    const admitted = staged.admit(request, JSON.stringify(request), deviceId, reply)
    if (admitted) {
      limitRuntimeRpcReplySize(
        admitted.request.id,
        reply,
        (id, code, message) => errorResponse(id, META, code, message),
        admitted.stager(undefined, false, undefined, { readyState: 1 })
      )(JSON.stringify(successResponse(admitted.request.id, META, { worktrees: WORKTREES })))
    }
    // A frame past this closes the desktop's shared control socket on main.
    assertJsonTextStructureWithinLimits(text, REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS)
    return JSON.parse(text)
  })
  return { call, methods }
}

function failure(code: string, message = ''): RuntimeRpcResponse<unknown> {
  return { id: 'r', ok: false, error: { code, message }, _meta: META }
}

const OK: RuntimeRpcResponse<unknown> = {
  id: 'r',
  ok: true,
  result: { worktrees: [] },
  _meta: META
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ServerReadsInParts', () => {
  it('reads 1,500 real-shaped rows that a plain read loses at both walls', async () => {
    const tokens = new JsonTextStructureValidator({ structuralTokens: 1e9, nestingDepth: 64 })
    tokens.consume(REPLY_TEXT)
    expect(Buffer.byteLength(REPLY_TEXT)).toBeGreaterThan(REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES)
    expect(tokens.usage().structuralTokens).toBeGreaterThan(
      REMOTE_RUNTIME_JSON_STRUCTURE_LIMITS.structuralTokens
    )
    const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
    const plain = Object.assign(
      (method: 'worktree.ps', params: unknown) => server.call(method, params),
      {
        floor: async () => {}
      }
    )

    expect(await fetchServerWorktreeRows('env-1', plain)).toBeNull()
    const reads = new ServerReadsInParts()
    const fetched = await fetchServerWorktreeRows('env-1', reads.forServer('env-1', server.call))

    expect(fetched?.rows).toHaveLength(1_500)
    expect(fetched?.rows[1_499]).toEqual({ ...WORKTREES[1_499], hostId: 'runtime:env-1' })
    expect(server.methods.filter((method) => method === 'rpc.readStagedReply')).toHaveLength(PARTS)
  })

  it.each([0, 0.999])(
    'spaces the next read 2 s per part, give or take 20%%, from when the read completed (random %d)',
    async (random) => {
      vi.spyOn(Math, 'random').mockReturnValue(random)
      const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
      const slowCall: ServerCall = async (method, params, options) => {
        if (method === 'rpc.readStagedReply') {
          // ast-grep-ignore: test-no-real-time-wait -- fake timers drive this part's delay
          await new Promise((resolve) => setTimeout(resolve, 1_000))
        }
        return server.call(method, params, options)
      }
      const reads = new ServerReadsInParts()
      const reader = reads.forServer('env-1', slowCall)
      let completedAt = 0
      const reading = reader('worktree.ps', {}).then((reply) => {
        completedAt = performance.now()
        return reply
      })
      await vi.advanceTimersByTimeAsync(10_000)
      expect((await reading).ok).toBe(true)
      expect(completedAt).toBeGreaterThanOrEqual(PARTS * 500)
      const floorEnd = completedAt + 2_000 * PARTS * (0.8 + random * 0.4)
      let floored = false
      void reader.floor().then(() => {
        floored = true
      })

      await vi.advanceTimersByTimeAsync(floorEnd - performance.now() - 5)
      expect(reads.deferred('env-1')).toBe(true)
      expect(floored).toBe(false)
      await vi.advanceTimersByTimeAsync(10)
      expect(reads.deferred('env-1')).toBe(false)
      expect(floored).toBe(true)
    }
  )

  it('answers ten reads after a refusal with one server call for 60 s, give or take 20%, and never as a floor', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const call = vi.fn<ServerCall>(async () => failure('reply_too_large'))
    const reads = new ServerReadsInParts()
    const reader = reads.forServer('env-1', call)

    for (let index = 0; index < 11; index++) {
      expect((await reader('worktree.ps', {})).ok).toBe(false)
    }
    expect(call).toHaveBeenCalledTimes(1)
    expect(reads.deferred('env-1')).toBe(false)
    await vi.advanceTimersByTimeAsync(48_000)
    await reader('worktree.ps', {})
    expect(call).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(48_000)
    call.mockResolvedValueOnce(OK)
    expect((await reader('worktree.ps', {})).ok).toBe(true)
    await reader('worktree.ps', {})
    expect(call).toHaveBeenCalledTimes(4)
  })

  it('reads a restarted server through the wrapper again, though the listing names no runtime', async () => {
    let runtimeId = 'rt-1'
    const call = vi.fn<ServerCall>(async (method) =>
      method === 'rpc.callInParts'
        ? failure('method_not_found', 'Unknown method: rpc.callInParts')
        : { ...OK, _meta: { runtimeId } }
    )
    const reader = new ServerReadsInParts().forServer('env-1', call)

    await reader('worktree.ps', {})
    await reader('worktree.ps', {})
    runtimeId = 'rt-2'
    await reader('worktree.ps', {})
    await reader('worktree.ps', {})
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'rpc.callInParts',
      'worktree.ps',
      'worktree.ps',
      'worktree.ps',
      'rpc.callInParts',
      'worktree.ps'
    ])
  })

  it.each([
    ['method_not_found', 'Unknown method: rpc.callInParts'],
    ['forbidden', 'rpc.callInParts is not allowed for this device']
  ])(
    'reads plainly from then on when the server answers %s naming the wrapper',
    async (code, message) => {
      const call = vi.fn<ServerCall>(async (method) =>
        method === 'rpc.callInParts' ? failure(code, message) : OK
      )
      const reads = new ServerReadsInParts()
      const reader = reads.forServer('env-1', call, 5_000)

      expect(await reader('worktree.ps', { limit: 1 })).toEqual(OK)
      expect(await reader('worktree.ps', { limit: 1 })).toEqual(OK)
      expect(call.mock.calls.map(([method]) => method)).toEqual([
        'rpc.callInParts',
        'worktree.ps',
        'worktree.ps'
      ])
      expect(call.mock.calls[1]![2]?.timeoutMs).toBeLessThanOrEqual(5_000)
    }
  )

  it('passes other refusals through without a plain resend', async () => {
    const call = vi.fn<ServerCall>(async () =>
      failure('method_not_found', 'Unknown method: worktree.ps')
    )
    const reads = new ServerReadsInParts()

    expect((await reads.forServer('env-1', call)('worktree.ps', {})).ok).toBe(false)
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('counts parts that miss the shared 120 s deadline as a refusal', async () => {
    const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
    const partTimeouts: number[] = []
    const stalling: ServerCall = async (method, params, options) => {
      if (method !== 'rpc.readStagedReply') {
        return server.call(method, params, options)
      }
      // The transport gives up at the time left before the deadline.
      partTimeouts.push(options!.timeoutMs!)
      return new Promise((_, reject) =>
        setTimeout(() => reject(new Error('timed out')), options!.timeoutMs)
      )
    }
    const reads = new ServerReadsInParts()
    const reading = reads.forServer('env-1', stalling)('worktree.ps', {})
    await vi.advanceTimersByTimeAsync(150_000)

    expect(await reading).toMatchObject({ ok: false, error: { code: 'reply_too_large' } })
    // The missed deadline is a refusal: the next read is answered without asking the server.
    expect(await reads.forServer('env-1', stalling)('worktree.ps', {})).toMatchObject({
      error: { code: 'reply_too_large' }
    })
    expect(partTimeouts).toEqual([120_000])
  })

  it('spaces a retry after a failure before the handle by one part, or by the parts of the last read', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const reads = new ServerReadsInParts()
    const failing = vi.fn<ServerCall>(async () => {
      throw new Error('timed out')
    })
    await expect(reads.forServer('env-1', failing)('worktree.ps', {})).rejects.toThrow()
    expect(reads.deferred('env-1')).toBe(true)
    await vi.advanceTimersByTimeAsync(2_400)
    expect(reads.deferred('env-1')).toBe(false)

    const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
    await reads.forServer('env-2', server.call)('worktree.ps', {})
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(reads.forServer('env-2', failing)('worktree.ps', {})).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(2_400 * (PARTS - 1))
    expect(reads.deferred('env-2')).toBe(true)
  })

  it('ends a floor wait when the server is forgotten, and sends it nothing more', async () => {
    const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
    const reads = new ServerReadsInParts()
    const reader = reads.forServer('env-1', server.call)
    await reader('worktree.ps', {})
    const sent = server.methods.length
    let floored = false
    void reader.floor().then(() => {
      floored = true
    })

    reads.forgetAllBut(new Set())
    await vi.advanceTimersByTimeAsync(0)
    expect(floored).toBe(true)
    expect(reads.deferred('env-1')).toBe(false)
    await expect(reader('worktree.ps', {})).rejects.toThrow()
    expect(server.methods).toHaveLength(sent)
  })

  it('serves three desktops and a phone from one staging total; a full total refuses only the reader it fills', async () => {
    const staged = new RuntimeRpcStagedReplies(() => 'rt-1')
    const desktops = ['desktop-1', 'desktop-2', 'desktop-3'].map((deviceId) => ({
      server: stagingServer(staged, deviceId),
      reads: new ServerReadsInParts()
    }))
    const phoneHandle = staged.stage('phone-1', REPLY_TEXT, Buffer.byteLength(REPLY_TEXT))!
    const phone = readRuntimeRpcStagedReply(
      { id: 'r', ok: false, error: { code: 'reply_staged', message: '', data: phoneHandle } },
      async ({ replyId, offset }) => ({
        id: 'p',
        ok: true,
        result: { text: staged.read('phone-1', replyId, offset)! },
        _meta: META
      }),
      { parse: JSON.parse }
    )
    const rows = await Promise.all(
      desktops.map(({ server, reads }) =>
        fetchServerWorktreeRows('env-1', reads.forServer('env-1', server.call))
      )
    )
    expect(rows.map((fetched) => fetched?.rows.length)).toEqual([1_500, 1_500, 1_500])
    expect((await phone).ok).toBe(true)

    const filler = staged.stage('filler', 'x', RUNTIME_RPC_MAX_STAGED_REPLY_BYTES)!
    staged.stage('filler-2', 'x', RUNTIME_RPC_MAX_STAGED_REPLY_BYTES)
    const fourth = { server: stagingServer(staged, 'desktop-4'), reads: new ServerReadsInParts() }
    const reader = fourth.reads.forServer('env-1', fourth.server.call)
    expect(await fetchServerWorktreeRows('env-1', reader)).toBeNull()
    staged.read('filler', filler.replyId, 0)
    await vi.advanceTimersByTimeAsync(30_000)
    const first = desktops[0]!
    const again = await fetchServerWorktreeRows(
      'env-1',
      first.reads.forServer('env-1', first.server.call)
    )
    expect(again?.rows).toHaveLength(1_500)
    expect(await fetchServerWorktreeRows('env-1', reader)).toBeNull()
    expect(fourth.server.call).toHaveBeenCalledTimes(1)
  })
})

describe('phone reads during a floor', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refresh and announcer read only these.
  const host = {
    environmentId: 'env-1',
    identity: { pairingRevision: 1, runtimeId: 'rt-1' },
    rowChanges: true
  } as DescribedRelayHost

  it('answers with the rows held at once and still runs the read after the floor', async () => {
    let deferred = true
    const refresh = vi.fn(() => new Promise<undefined>(() => {}))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refresh reads only these.
    const serverRows = {
      refresh,
      reads: { deferred: () => deferred }
    } as unknown as ServerWorktreeRows
    const refreshed = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refresh reads only this.
    const announcer = { refreshed } as unknown as RelayHostRowsAnnouncer

    await expect(
      refreshRelayedRows({ serverRows }, announcer, host, 'exact')
    ).resolves.toBeUndefined()
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refreshed).toHaveBeenCalledTimes(1)
    deferred = false
    const bounded = refreshRelayedRows({ serverRows }, announcer, host, 'exact')
    await vi.advanceTimersByTimeAsync(5_000)
    await bounded
    expect(refreshed).toHaveBeenCalledTimes(2)
  })

  it('sends a held notice once one read lands, though the refresh loop behind it keeps going', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
    const reads = new ServerReadsInParts()
    const reader = reads.forServer('env-1', server.call)
    await reader('worktree.ps', {})
    // As a producer's refresh while changes keep coming: a fetch, then the next fetch's floor.
    const refresh = async () => {
      await reader.floor()
      await reader('worktree.ps', {})
      await reader.floor()
      await new Promise(() => {})
    }
    let rowsChanged: () => void = () => {}
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the announcer reads only these.
    const hosts = {
      watchChanges: (_host: unknown, _expected: unknown, callbacks: WatchCallbacks) => {
        rowsChanged = () => callbacks.onRowsChanged?.()
        return { close: () => {}, current: () => true }
      },
      onStatusChanged: () => () => {},
      onEnvironmentRetired: () => () => {}
    } as unknown as MobileDesktopRelayHosts
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the announcer reads only these.
    const serverRows = { reads, refresh } as unknown as ServerWorktreeRows
    const changed = vi.fn()
    const { announcer } = announceRowChanges({ hosts, serverRows }, changed)
    announcer.hold(host, { connectionId: 'phone-1', onClose: () => {} })

    rowsChanged()
    await vi.advanceTimersByTimeAsync(2_000 * PARTS * 0.8 - 1_000)
    expect(changed).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('sends a held notice when the refresh it joined ends without another read', async () => {
    const reads = new ServerReadsInParts()
    const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
    await reads.forServer('env-1', server.call)('worktree.ps', {})
    let finish: () => void = () => {}
    // A refresh whose read already landed, still waiting on its catalog.
    const refresh = () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only these.
    const serverRows = { reads, refresh } as unknown as ServerWorktreeRows
    let rowsChanged: () => void = () => {}
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the announcer reads only these.
    const hosts = {
      watchChanges: (_host: unknown, _expected: unknown, callbacks: WatchCallbacks) => {
        rowsChanged = () => callbacks.onRowsChanged?.()
        return { close: () => {}, current: () => true }
      },
      onStatusChanged: () => () => {},
      onEnvironmentRetired: () => () => {}
    } as unknown as MobileDesktopRelayHosts
    const changed = vi.fn()
    const { announcer } = announceRowChanges({ hosts, serverRows }, changed)
    announcer.hold(host, { connectionId: 'phone-1', onClose: () => {} })

    rowsChanged()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(changed).not.toHaveBeenCalled()
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('sends a notice heard during a floor once the read after it lands, and forgets the floor on retirement', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
    let rowsChanged: () => void = () => {}
    let retire: (environmentId: string) => void = () => {}
    const status = {
      capabilities: [WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY],
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and rows read only these.
    const hosts = {
      list: () => ({
        environments: [{ id: 'env-1', name: 'Box', pairingRevision: 1, runtimeId: null }],
        statusByEnvironmentId: new Map([['env-1', { status, checkedAt: 1 }]]),
        sshTargetLabels: new Map(),
        sshConnectionStates: new Map()
      }),
      call: (
        _host: unknown,
        method: string,
        params: unknown,
        options?: MobileDesktopRelayCallOptions
      ) => server.call(method, params, options),
      watchChanges: (_host: unknown, _expected: unknown, callbacks: WatchCallbacks) => {
        rowsChanged = () => callbacks.onRowsChanged?.()
        return { close: () => {}, current: () => true }
      },
      onStatusChanged: () => () => {},
      onEnvironmentRetired: (listener: (environmentId: string) => void) => {
        retire = listener
        return () => {}
      }
    } as unknown as MobileDesktopRelayHosts
    const serverRows = new OnDemandServerWorktreeRows(hosts)
    const catalog = new MobileRelayHostCatalog({
      hosts,
      serverRows,
      hostLabelOverrides: () => new Map(),
      getWorkspaceSession: () => null
    })
    const changed = vi.fn()
    catalog.publishRowChanges(changed)
    const reading = catalog.worktrees('runtime:env-1', {
      connectionId: 'phone-1',
      onClose: () => {}
    })
    await vi.advanceTimersByTimeAsync(10)
    expect((await reading).worktrees).toHaveLength(1_500)
    const floorMs = 2_000 * PARTS * 0.8
    const wrapped = () => server.methods.filter((method) => method === 'rpc.callInParts').length

    rowsChanged()
    await vi.advanceTimersByTimeAsync(floorMs - 1_000)
    expect(changed).not.toHaveBeenCalled()
    expect(wrapped()).toBe(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(wrapped()).toBe(2)
    rowsChanged()
    await vi.advanceTimersByTimeAsync(floorMs - 1_000)
    expect(changed).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(changed).toHaveBeenCalledTimes(2)
    expect(wrapped()).toBe(3)

    expect(serverRows.reads.deferred('env-1')).toBe(true)
    retire('env-1')
    expect(serverRows.reads.deferred('env-1')).toBe(false)
  })
})
