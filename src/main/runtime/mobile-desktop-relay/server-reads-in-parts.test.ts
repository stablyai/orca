import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assertJsonTextStructureWithinLimits,
  JsonTextStructureCapacityError
} from '../../../shared/json-stream/json-text-structure-limit'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../shared/remote-runtime/remote-runtime-memory-limits'
import { REMOTE_RUNTIME_REPLY_JSON_STRUCTURE_LIMITS } from '../../../shared/remote-runtime/requests/remote-runtime-request-frames'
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
import { relayHostFence, type DescribedRelayHost } from './mobile-relay-host-descriptions'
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

/** A server answering worktree.ps through its real reply limit and staging, seen through the 512K-token reply wall. */
function stagingServer(
  staged: RuntimeRpcStagedReplies,
  deviceId = 'desktop-1',
  runtimeId = 'rt-1'
) {
  const meta = { runtimeId }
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
        (id, code, message) => errorResponse(id, meta, code, message),
        admitted.stager(undefined, false, undefined, { readyState: 1 })
      )(JSON.stringify(successResponse(admitted.request.id, meta, { worktrees: WORKTREES })))
    }
    // Each staged reply frame stays under the 512K-token reply frame wall.
    assertJsonTextStructureWithinLimits(text, REMOTE_RUNTIME_REPLY_JSON_STRUCTURE_LIMITS)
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
  it('reads 1,500 real-shaped rows that exceed the 4 MiB reply wall', async () => {
    expect(Buffer.byteLength(REPLY_TEXT)).toBeGreaterThan(REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES)
    const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
    const plain = (method: 'worktree.ps', params: unknown) => server.call(method, params)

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
      const dispatchedAt: number[] = []
      const slowCall: ServerCall = async (method, params, options) => {
        if (method === 'rpc.callInParts') {
          dispatchedAt.push(performance.now())
        }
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
      const next = reader('worktree.ps', {})

      await vi.advanceTimersByTimeAsync(floorEnd - performance.now() - 5)
      expect(reads.deferred('env-1')).toBe(true)
      expect(dispatchedAt).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(10)
      expect(reads.deferred('env-1')).toBe(false)
      expect(dispatchedAt).toHaveLength(2)
      expect(dispatchedAt[1]!).toBeGreaterThanOrEqual(floorEnd)
      await vi.advanceTimersByTimeAsync(10_000)
      expect((await next).ok).toBe(true)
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

  it('spaces a retry after a failure before the handle only when the last read came in parts', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999)
    const reads = new ServerReadsInParts()
    const failing = vi.fn<ServerCall>(async () => {
      throw new Error('timed out')
    })
    await expect(reads.forServer('env-1', failing)('worktree.ps', {})).rejects.toThrow()
    expect(reads.deferred('env-1')).toBe(false)

    const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
    await reads.forServer('env-2', server.call)('worktree.ps', {})
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(reads.forServer('env-2', failing)('worktree.ps', {})).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(2_400 * (PARTS - 1))
    expect(reads.deferred('env-2')).toBe(true)
  })

  it('classifies over-budget joined replies as reply_too_large while keeping malformed JSON invalid', async () => {
    const overTokenReply = `{"id":"r1","ok":true,"result":{"worktrees":[${'[],'.repeat(1_400_000)}[]]}}`
    const staged = new RuntimeRpcStagedReplies(() => 'rt-1')
    const handle = staged.stage('desktop-1', overTokenReply, Buffer.byteLength(overTokenReply))!
    const call = vi.fn<ServerCall>(async (method, params) => {
      if (method === 'rpc.callInParts') {
        return {
          id: 'r1',
          ok: false,
          error: { code: 'reply_in_parts', message: '', data: handle },
          _meta: META
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rpc.readStagedReply passes { replyId, offset }.
      const { replyId, offset } = params as { replyId: string; offset: number }
      return {
        id: 'p',
        ok: true,
        result: { text: staged.read('desktop-1', replyId, offset)! },
        _meta: META
      }
    })
    const reads = new ServerReadsInParts()
    const first = await reads.forServer('env-1', call)('worktree.ps', {})
    expect(first).toMatchObject({ ok: false, error: { code: 'reply_too_large' }, _meta: META })
    const callsAfterFirst = call.mock.calls.length
    expect(await reads.forServer('env-1', call)('worktree.ps', {})).toEqual(first)
    expect(call).toHaveBeenCalledTimes(callsAfterFirst)

    const badStaged: RuntimeRpcResponse<unknown> = {
      id: 'r2',
      ok: false,
      error: { code: 'reply_staged', message: '', data: { replyId: 'x', length: 5 } },
      _meta: META
    }
    await expect(
      readRuntimeRpcStagedReply(
        badStaged,
        async () => ({ id: 'p', ok: true, result: { text: '{"id"' }, _meta: META }),
        {
          parse: () => {
            throw new JsonTextStructureCapacityError('structuralTokens', 1)
          }
        }
      )
    ).resolves.toMatchObject({ ok: false, error: { code: 'reply_too_large' }, _meta: META })
    await expect(
      readRuntimeRpcStagedReply(badStaged, async () => ({
        id: 'p',
        ok: true,
        result: { text: '{"id"' },
        _meta: META
      }))
    ).rejects.toMatchObject({ code: 'invalid_runtime_response' })
  })

  it('probes rpc.callInParts immediately on plain reply_too_large after a server restart', async () => {
    let runtimeId = 'rt-1'
    let supportsWrapper = false
    const wrapped = stagingServer(new RuntimeRpcStagedReplies(() => runtimeId))
    const methods: string[] = []
    const call = vi.fn<ServerCall>(async (method, params, options) => {
      methods.push(method)
      if (method === 'rpc.callInParts' && !supportsWrapper) {
        return {
          id: 'r',
          ok: false,
          error: { code: 'method_not_found', message: 'Unknown method: rpc.callInParts' },
          _meta: { runtimeId }
        }
      }
      if (method === 'worktree.ps') {
        return {
          id: 'r',
          ok: false,
          error: { code: 'reply_too_large', message: 'too large' },
          _meta: { runtimeId }
        }
      }
      return wrapped.call(method, params, options)
    })
    const reads = new ServerReadsInParts(0)
    const reader = reads.forServer('env-1', call, 5_000)
    expect(await reader('worktree.ps', {})).toMatchObject({
      ok: false,
      error: { code: 'reply_too_large' }
    })

    // Restart into another old server: probe once, reuse plain refusal without a second plain read.
    runtimeId = 'rt-2'
    methods.length = 0
    expect(await reader('worktree.ps', {})).toMatchObject({
      ok: false,
      error: { code: 'reply_too_large' }
    })
    expect(methods).toEqual(['worktree.ps', 'rpc.callInParts'])

    // Restart into an upgraded server: probes rpc.callInParts and succeeds on the very first read.
    runtimeId = 'rt-3'
    supportsWrapper = true
    methods.length = 0
    expect((await reader('worktree.ps', {})).ok).toBe(true)
    expect(methods.slice(0, 2)).toEqual(['worktree.ps', 'rpc.callInParts'])
  })

  it('preserves the multipart floor after a server restart while clearing parts on a single-frame reply', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const reads = new ServerReadsInParts()
    // Read 1 on runtime rt-1 sets server.runtimeId = 'rt-1'.
    expect((await reads.forServer('env-1', async () => OK)('worktree.ps', {})).ok).toBe(true)
    expect(reads.deferred('env-1')).toBe(false)

    // Restart to rt-2 returning a multipart reply: must keep rt-2's parts and schedule its full floor.
    const restarted = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-2'), 'desktop-1', 'rt-2')
    const fetched = await fetchServerWorktreeRows('env-1', reads.forServer('env-1', restarted.call))
    expect(fetched?.rows).toHaveLength(1_500)
    const floorMs = 2_000 * PARTS * 0.8
    expect(reads.deferred('env-1')).toBe(true)
    await vi.advanceTimersByTimeAsync(floorMs - 10)
    expect(reads.deferred('env-1')).toBe(true)
    await vi.advanceTimersByTimeAsync(20)
    expect(reads.deferred('env-1')).toBe(false)

    // Restart to rt-3 returning a single-frame reply: clears parts so a later throw sets no floor.
    const single = await reads.forServer('env-1', async () => ({
      ...OK,
      _meta: { runtimeId: 'rt-3' }
    }))('worktree.ps', {})
    expect(single.ok).toBe(true)
    await expect(
      reads.forServer('env-1', async () => {
        throw new Error('transient')
      })('worktree.ps', {})
    ).rejects.toThrow()
    expect(reads.deferred('env-1')).toBe(false)
  })

  it('stops part reads at the 120 s deadline and on retirement without dispatching extra parts', async () => {
    const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
    let partCalls = 0
    const slowParts: ServerCall = async (method, params, options) => {
      if (method === 'rpc.readStagedReply') {
        partCalls += 1
        // Each part stays under the server's 60 s idle expiry, while cumulative time crosses 120 s after part 3.
        const delayMs = partCalls <= 2 ? 55_000 : partCalls === 3 ? 15_000 : 0
        if (delayMs > 0) {
          // ast-grep-ignore: test-no-real-time-wait -- fake timers drive past the 120 s deadline
          await new Promise((resolve) => setTimeout(resolve, delayMs))
        }
      }
      return server.call(method, params, options)
    }
    const reads = new ServerReadsInParts()
    const reading = reads.forServer('env-1', slowParts)('worktree.ps', {})
    await vi.advanceTimersByTimeAsync(125_000)
    expect(await reading).toMatchObject({
      ok: false,
      error: { code: 'reply_too_large' },
      _meta: META
    })
    expect(partCalls).toBe(3)

    const reads2 = new ServerReadsInParts()
    let partCalls2 = 0
    const retireAfterFirst: ServerCall = async (method, params, options) => {
      if (method === 'rpc.readStagedReply') {
        partCalls2 += 1
        if (partCalls2 === 1) {
          reads2.forget('env-2')
        }
      }
      return server.call(method, params, options)
    }
    await expect(reads2.forServer('env-2', retireAfterFirst)('worktree.ps', {})).rejects.toThrow()
    expect(partCalls2).toBe(1)
  })

  it('ends queued floor waits when the server is forgotten, sends nothing more, and unblocks a fresh reader', async () => {
    const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
    const reads = new ServerReadsInParts()
    const reader = reads.forServer('env-1', server.call)
    await reader('worktree.ps', {})
    const sent = server.methods.length
    const firstQueued = reader('worktree.ps', {})
    const secondQueued = reader('worktree.ps', {})
    // Attach handlers before abort settles the promises asynchronously.
    const firstResult = expect(firstQueued).rejects.toThrow()
    const secondResult = expect(secondQueued).rejects.toThrow()

    // Let the first queued read enter waitForFloor before retiring the server.
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)

    reads.forgetAllBut(new Set())
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(0)
    await firstResult
    await secondResult
    expect(reads.deferred('env-1')).toBe(false)
    await expect(reader('worktree.ps', {})).rejects.toThrow()
    expect(server.methods).toHaveLength(sent)

    // Reconnecting gets a fresh per-server queue with no stale floor.
    const fresh = reads.forServer('env-1', async () => OK)
    expect((await fresh('worktree.ps', {})).ok).toBe(true)
  })

  it('spaces concurrent coarse and exact reads inside the per-server queue, updates sentAt, and never delays other servers', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const floorMs = 2_000 * PARTS * 0.8
    const fence = relayHostFence({ pairingRevision: 1, runtimeId: 'rt-1' })

    const makeFixture = () => {
      const server = stagingServer(new RuntimeRpcStagedReplies(() => 'rt-1'))
      const dispatchedAt: { envId: string; at: number }[] = []
      const callFor =
        (envId: string): ServerCall =>
        async (method, params, options) => {
          if (method === 'rpc.callInParts') {
            dispatchedAt.push({ envId, at: performance.now() })
          }
          if (method === 'rpc.readStagedReply') {
            // ast-grep-ignore: test-no-real-time-wait -- fake timers drive staged part transfer time
            await new Promise((resolve) => setTimeout(resolve, 100))
          }
          return server.call(method, params, options)
        }
      const status = {
        capabilities: [WORKTREE_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY],
        runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
        minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: OnDemandServerWorktreeRows reads only these fields.
      const hosts = {
        list: () => ({
          environments: [
            { id: 'env-1', name: 'Box 1', pairingRevision: 1, runtimeId: 'rt-1' },
            { id: 'env-2', name: 'Box 2', pairingRevision: 1, runtimeId: 'rt-1' }
          ],
          statusByEnvironmentId: new Map([
            ['env-1', { status, checkedAt: 1 }],
            ['env-2', { status, checkedAt: 1 }]
          ]),
          sshTargetLabels: new Map(),
          sshConnectionStates: new Map()
        }),
        call: (
          target: { environmentId: string },
          method: string,
          params: unknown,
          options?: MobileDesktopRelayCallOptions
        ) => callFor(target.environmentId)(method, params, options),
        watchChanges: () => ({ close: () => {}, current: () => true }),
        onStatusChanged: () => () => {},
        onEnvironmentRetired: () => () => {}
      } as unknown as MobileDesktopRelayHosts
      return { rows: new OnDemandServerWorktreeRows(hosts), dispatchedAt }
    }

    // Case 1: coarse and exact both arrive during an active floor, plus another server reads immediately.
    const sameFloor = makeFixture()
    const seed = sameFloor.rows.refresh('env-1', undefined, 'coarse')
    await vi.advanceTimersByTimeAsync(1_000)
    await seed
    expect(sameFloor.rows.reads.deferred('env-1')).toBe(true)

    let coarseDoneAt = -1
    const coarse = sameFloor.rows.refresh('env-1', undefined, 'coarse').then((r) => {
      coarseDoneAt = performance.now()
      return r
    })
    const exact = sameFloor.rows.refresh('env-1', undefined, 'exact')

    // env-2 must dispatch immediately while env-1 sits in its floor wait.
    const otherStart = performance.now()
    const other = sameFloor.rows.refresh('env-2', undefined, 'exact')
    await vi.advanceTimersByTimeAsync(1_000)
    await other
    const otherDispatch = sameFloor.dispatchedAt.find((entry) => entry.envId === 'env-2')
    expect(otherDispatch?.at).toBe(otherStart)

    await vi.advanceTimersByTimeAsync(floorMs * 3)
    await Promise.all([coarse, exact])
    const env1Dispatches = sameFloor.dispatchedAt
      .filter((entry) => entry.envId === 'env-1')
      .map((entry) => entry.at)
    expect(env1Dispatches).toHaveLength(3)
    expect(env1Dispatches[2]! - coarseDoneAt).toBeGreaterThanOrEqual(floorMs)
    expect(sameFloor.rows.sentAt('env-1', fence, 'coarse')).toBeGreaterThanOrEqual(
      env1Dispatches[1]!
    )
    expect(sameFloor.rows.sentAt('env-1', fence, 'exact')).toBeGreaterThanOrEqual(
      env1Dispatches[2]!
    )

    // Case 2: exact arrives while coarse is already in flight (no floor yet).
    const inFlight = makeFixture()
    let firstDoneAt = -1
    const first = inFlight.rows.refresh('env-1', undefined, 'coarse').then((r) => {
      firstDoneAt = performance.now()
      return r
    })
    await vi.advanceTimersByTimeAsync(50)
    const second = inFlight.rows.refresh('env-1', undefined, 'exact')
    await vi.advanceTimersByTimeAsync(floorMs * 2)
    await Promise.all([first, second])

    const inFlightDispatches = inFlight.dispatchedAt.map((entry) => entry.at)
    expect(inFlightDispatches).toHaveLength(2)
    expect(inFlightDispatches[1]! - firstDoneAt).toBeGreaterThanOrEqual(floorMs)
    expect(inFlight.rows.sentAt('env-1', fence, 'exact')).toBeGreaterThanOrEqual(
      inFlightDispatches[1]!
    )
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
      rows: () => null,
      reads: { deferred: () => deferred }
    } as unknown as ServerWorktreeRows
    const refreshed = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refresh reads only this.
    const announcer = { refreshed, announceAfterRead: vi.fn() } as unknown as RelayHostRowsAnnouncer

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
    const serverRows = { reads, refresh, rows: () => null } as unknown as ServerWorktreeRows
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
