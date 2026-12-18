import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RUNTIME_RPC_STAGED_REPLY_PART_CHARS,
  RuntimeRpcReadStagedReplyParamsSchema
} from '../../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { LogicalClientCutoverError } from '../../../transport/connection/logical-client-cutover-error'
import { markRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import {
  openRpcRequestBudget,
  resolvePostConnectRequestTimeout
} from '../../../transport/rpc/rpc-request-budget'
import { BridgeClientClosedError, BridgeReplyRefusedError } from './bridge-client-errors'
import { createBridgeReplyInParts } from './bridge-client-reply-in-parts'

const meta = { runtimeId: 'desktop' }
const PART = RUNTIME_RPC_STAGED_REPLY_PART_CHARS

type Sent = { method: string; params: unknown; options: SendRequestOptions | undefined }

// What the app hands the page: each request's reply as the desktop answered it.
function desktop(
  answer: (sent: Sent, sentBefore: readonly Sent[]) => RpcResponse,
  connected = true
) {
  const sent: Sent[] = []
  const client = createBridgeReplyInParts(
    async (method, params, options) => {
      const request = { method, params, options }
      const reply = answer(request, sent)
      sent.push(request)
      return reply
    },
    () => connected
  )
  return { client, sent, methods: () => sent.map((request) => request.method) }
}

const failed = (code: string, data?: unknown): RpcResponse => ({
  id: 'r1',
  ok: false,
  error: { code, message: code, ...(data === undefined ? {} : { data }) },
  _meta: meta
})
const kept = (replyId: string, length: number) => failed('reply_in_parts', { replyId, length })
const gone = failed('not_found')
const part = (text: string, sent: Sent): RpcResponse => {
  const { offset } = RuntimeRpcReadStagedReplyParamsSchema.parse(sent.params)
  return { id: 'p', ok: true, result: { text: text.slice(offset, offset + PART) }, _meta: meta }
}
const largeReply = (fill: string) =>
  JSON.stringify({
    id: 'r1',
    ok: true,
    result: { worktrees: fill.repeat(2 * PART + 5) },
    _meta: meta
  })

describe('a page request whose reply can outgrow the app hand-off', () => {
  // The clock stands still unless a test moves it, so a time limit that is passed on is exact.
  beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'] }))
  afterEach(() => void vi.restoreAllMocks().useRealTimers())

  it('sends every other request exactly as given', async () => {
    const { client, sent } = desktop(() => ({ id: 'r1', ok: true, result: 1, _meta: meta }))
    await client.sendRequest('worktree.list', { repo: 'a' }, { timeoutMs: 5 })
    expect(sent).toEqual([
      { method: 'worktree.list', params: { repo: 'a' }, options: { timeoutMs: 5 } }
    ])
  })

  it('returns a reply that fits as the desktop sent it, in one round trip', async () => {
    const fits: RpcResponse = { id: 'r1', ok: true, result: { worktrees: [] }, _meta: meta }
    const { client, sent } = desktop(() => fits)
    expect(await client.sendRequest('worktree.ps', { limit: 10 }, { timeoutMs: 5 })).toBe(fits)
    expect(sent).toEqual([
      {
        method: 'rpc.callInParts',
        params: {
          method: 'worktree.ps',
          // The field the app adds to a plain worktree.ps, which it cannot see inside the wrapper.
          params: { limit: 10, supportsWorktreeVisibilitySourceDefaults: true }
        },
        options: { timeoutMs: 5 }
      }
    ])
  })

  it('reads a large reply from the desktop in parts', async () => {
    const reply = largeReply('w')
    const { client, methods } = desktop((sent) =>
      sent.method === 'rpc.callInParts' ? kept('reply-1', reply.length) : part(reply, sent)
    )
    expect(await client.sendRequest('worktree.ps', { limit: 10 })).toEqual(JSON.parse(reply))
    expect(methods()).toEqual([
      'rpc.callInParts',
      'rpc.readStagedReply',
      'rpc.readStagedReply',
      'rpc.readStagedReply'
    ])
  })

  it('asks again once when the desktop no longer holds the reply, as after a dropped connection', async () => {
    const reply = largeReply('w')
    const { client, methods } = desktop((sent, before) => {
      if (sent.method === 'rpc.callInParts') {
        return kept(`reply-${before.length}`, reply.length)
      }
      const { replyId, offset } = RuntimeRpcReadStagedReplyParamsSchema.parse(sent.params)
      // The first reply is freed after its first part; the second one is read to the end.
      return replyId === 'reply-0' && offset > 0 ? gone : part(reply, sent)
    })
    expect(await client.sendRequest('worktree.ps', { limit: 10 })).toEqual(JSON.parse(reply))
    expect(methods().filter((method) => method === 'rpc.callInParts')).toHaveLength(2)
  })

  // What the app's client rejects every request in flight with when its socket closes.
  const dropped = () => markRpcDeliveryUnknown(new Error('Connection interrupted'))
  const pathSwitched = () => new LogicalClientCutoverError(dropped())

  // A desktop that answers `after` part reads, then throws `failure()` for the next `failures`.
  function failingDesktop(
    failures: number,
    failure: (request: Sent) => Error,
    connected = true,
    after = 0
  ) {
    const reply = largeReply('w')
    let thrown = -after
    const desk = desktop((sent, before) => {
      if (sent.method === 'rpc.callInParts') {
        return kept(`reply-${before.length}`, reply.length)
      }
      thrown += 1
      if (thrown > 0 && thrown <= failures) {
        throw failure(sent)
      }
      return part(reply, sent)
    }, connected)
    const asks = () => desk.sent.filter((request) => request.method === 'rpc.callInParts')
    return { ...desk, reply, asks }
  }

  it('asks again once when the app switches connection path under a part request', async () => {
    const { client, reply, asks } = failingDesktop(1, () => {
      vi.advanceTimersByTime(400)
      return pathSwitched()
    })
    const options = { timeoutMs: 1_000, beforeSend: () => {} }
    expect(await client.sendRequest('worktree.ps', { limit: 10 }, options)).toEqual(
      JSON.parse(reply)
    )
    // The second ask gets the time the caller has left, and not the caller's check before sending.
    expect(asks().map((ask) => ask.options)).toStrictEqual([
      options,
      { timeoutMs: 600, budgetSpansConnect: true }
    ])
  })

  it('reports a second path switch to the caller, without asking forever', async () => {
    const { client, asks } = failingDesktop(2, pathSwitched)
    await expect(client.sendRequest('worktree.ps', { limit: 10 })).rejects.toThrow(
      'RPC interrupted by connection migration'
    )
    expect(asks()).toHaveLength(2)
  })

  const timedOut = () => markRpcDeliveryUnknown(new Error('Request timed out: rpc.readStagedReply'))
  it.each([
    { name: 'a dropped connection', failure: dropped },
    { name: 'a part that timed out', failure: timedOut },
    { name: 'the page closing', failure: () => new BridgeClientClosedError() },
    { name: 'a part the page cannot read', failure: () => new BridgeReplyRefusedError('too-deep') },
    {
      name: 'a path switch that left the app disconnected',
      failure: pathSwitched,
      connected: false
    },
    { name: 'a path switch for a caller that gave up', failure: pathSwitched, aborts: true },
    {
      name: "a path switch after the caller's time ran out",
      failure: pathSwitched,
      timeoutMs: 1_000
    }
  ])('does not ask again after $name', async ({ failure, connected, aborts, timeoutMs }) => {
    const abort = new AbortController()
    const { client, asks } = failingDesktop(
      1,
      () => {
        vi.advanceTimersByTime(timeoutMs ?? 0)
        return aborts ? (abort.abort(), failure()) : failure()
      },
      connected
    )
    const options = { signal: abort.signal, timeoutMs }
    await expect(client.sendRequest('worktree.ps', { limit: 10 }, options)).rejects.toThrow()
    expect(asks()).toHaveLength(1)
  })

  it('fails the next part at once after a drop, for a caller that does not wait to reconnect', async () => {
    // What the app's client does with a request made while disconnected: reject it, or wait.
    const whileDisconnected = (request: Sent) =>
      new Error(request.options?.failWhenDisconnected ? 'Not connected' : 'would wait')
    const { client, sent, asks } = failingDesktop(1, whileDisconnected, true, 2)
    const options = { failWhenDisconnected: true, beforeSend: () => {} }
    await expect(client.sendRequest('worktree.ps', { limit: 10 }, options)).rejects.toThrow(
      'Not connected'
    )
    expect(sent[1]?.options).toStrictEqual({ failWhenDisconnected: true })
    expect(asks()).toHaveLength(1)
  })

  it('reports the failure when the reply is gone a second time, without asking forever', async () => {
    const { client, methods } = desktop((sent) =>
      sent.method === 'rpc.callInParts' ? kept('reply-1', 3 * PART) : gone
    )
    expect(await client.sendRequest('worktree.ps', { limit: 10 })).toBe(gone)
    expect(methods().filter((method) => method === 'rpc.callInParts')).toHaveLength(2)
  })

  it.each([
    { code: 'method_not_found', message: 'Unknown method: rpc.callInParts' },
    { code: 'forbidden', message: "Method 'rpc.callInParts' is not available to mobile clients" }
  ])('falls back to the single request on an older desktop ($code)', async (error) => {
    const whole: RpcResponse = { id: 'r2', ok: true, result: { worktrees: ['a'] }, _meta: meta }
    const allowed: number[] = []
    const { client, sent, methods } = desktop((request) => {
      if (request.method === 'rpc.callInParts') {
        vi.advanceTimersByTime(4_000)
        return { id: 'r1', ok: false, error, _meta: meta }
      }
      // The app's own arithmetic for a request that waits 5 s for a reconnect before it is sent.
      const budget = openRpcRequestBudget(request.options)
      vi.advanceTimersByTime(5_000)
      allowed.push(resolvePostConnectRequestTimeout(budget, 30_000))
      return whole
    })
    const options = { timeoutMs: 10_000, beforeSend: () => {} }
    expect(await client.sendRequest('worktree.ps', { limit: 10 }, options)).toBe(whole)
    // The second request leaves out the caller's check and, even after a reconnect, ends by the caller's limit.
    expect(sent[1]).toStrictEqual({
      method: 'worktree.ps',
      params: { limit: 10 },
      options: { timeoutMs: 6_000, budgetSpansConnect: true }
    })
    expect(allowed).toEqual([1_000])
    // It does not ask the same desktop twice.
    await client.sendRequest('worktree.ps', { limit: 10 })
    expect(methods()).toEqual(['rpc.callInParts', 'worktree.ps', 'worktree.ps'])
    // After a reconnect the desktop may have been updated.
    client.connectionChanged()
    await client.sendRequest('worktree.ps', { limit: 10 })
    expect(methods().slice(3)).toEqual(['rpc.callInParts', 'worktree.ps'])
    // Once the caller's time is up, nothing more is sent.
    client.connectionChanged()
    await expect(
      client.sendRequest('worktree.ps', { limit: 10 }, { timeoutMs: 4_000 })
    ).rejects.toThrow('Request timed out: worktree.ps')
    expect(methods().slice(5)).toEqual(['rpc.callInParts'])
  })

  it('reads the clock once for the time left, so a later request never gets zero or less', async () => {
    // Every look at the clock finds it 600 ms later, so the limit passes between two looks.
    let now = 0
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 600))
    const error = { code: 'method_not_found', message: 'Unknown method: rpc.callInParts' }
    const { client, sent } = desktop((request) =>
      request.method === 'rpc.callInParts' ? { id: 'r1', ok: false, error, _meta: meta } : gone
    )
    await client.sendRequest('worktree.ps', { limit: 10 }, { timeoutMs: 1_000 })
    expect(sent[1]?.options).toStrictEqual({ timeoutMs: 400, budgetSpansConnect: true })
  })

  it.each([
    // The desktop refusing the request itself is its answer, not a sign of an older desktop.
    { code: 'forbidden', message: "Method 'worktree.ps' is not available to mobile clients" },
    { code: 'runtime_busy', message: 'busy' }
  ])('passes any other failure through ($code)', async (error) => {
    const failure: RpcResponse = { id: 'r1', ok: false, error, _meta: meta }
    const { client, methods } = desktop(() => failure)
    expect(await client.sendRequest('worktree.ps', { limit: 10 })).toBe(failure)
    await client.sendRequest('worktree.ps', { limit: 10 })
    expect(methods()).toEqual(['rpc.callInParts', 'rpc.callInParts'])
  })
})
