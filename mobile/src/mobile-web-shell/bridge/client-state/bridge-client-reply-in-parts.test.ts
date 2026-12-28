import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RUNTIME_RPC_STAGED_REPLY_PART_CHARS,
  RuntimeRpcReadStagedReplyParamsSchema
} from '../../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { LogicalClientCutoverError } from '../../../transport/connection/logical-client-cutover-error'
import { markRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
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
})
