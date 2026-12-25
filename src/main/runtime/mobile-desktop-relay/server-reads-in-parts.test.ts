import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assertJsonTextStructureWithinLimits,
  JsonTextStructureCapacityError
} from '../../../shared/json-stream/json-text-structure-limit'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../shared/remote-runtime/remote-runtime-memory-limits'
import { REMOTE_RUNTIME_REPLY_JSON_STRUCTURE_LIMITS } from '../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import { readRuntimeRpcStagedReply } from '../../../shared/remote-runtime/requests/runtime-rpc-staged-reply-read'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { RUNTIME_RPC_STAGED_REPLY_PART_CHARS } from '../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { RpcRequest } from '../rpc/core'
import { errorResponse, successResponse } from '../rpc/responses/rpc-response'
import { limitRuntimeRpcReplySize } from '../rpc/server/runtime-rpc-reply-size-limit'
import { RuntimeRpcStagedReplies } from '../rpc/server/runtime-rpc-staged-replies'
import { ServerReadsInParts, type ServerCall } from './server-reads-in-parts'
import { fetchServerWorktreeRows } from './server-worktree-fetch'

const META = { runtimeId: 'rt-1' }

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
})
