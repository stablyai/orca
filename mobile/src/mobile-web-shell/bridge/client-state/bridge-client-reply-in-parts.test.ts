import { describe, expect, it } from 'vitest'
import { RUNTIME_RPC_STAGED_REPLY_PART_CHARS } from '../../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { createBridgeReplyInParts } from './bridge-client-reply-in-parts'

const meta = { runtimeId: 'desktop' }
const PART = RUNTIME_RPC_STAGED_REPLY_PART_CHARS

type Sent = { method: string; params: unknown; options: SendRequestOptions | undefined }

// What the app hands the page: each request's reply as the desktop answered it.
function desktop(answer: (sent: Sent, sentBefore: readonly Sent[]) => RpcResponse) {
  const sent: Sent[] = []
  const client = createBridgeReplyInParts(async (method, params, options) => {
    const request = { method, params, options }
    const reply = answer(request, sent)
    sent.push(request)
    return reply
  })
  return { client, sent, methods: () => sent.map((request) => request.method) }
}

const kept = (replyId: string, length: number): RpcResponse => ({
  id: 'r1',
  ok: false,
  error: { code: 'reply_in_parts', message: 'in parts', data: { replyId, length } },
  _meta: meta
})
const gone: RpcResponse = {
  id: 'p',
  ok: false,
  error: { code: 'not_found', message: 'That staged reply is gone. Run the command again.' },
  _meta: meta
}
const part = (text: string, sent: Sent): RpcResponse => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the reader sends these params
  const { offset } = sent.params as { offset: number }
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
  it('sends every other request exactly as given', async () => {
    const { client, sent } = desktop(() => ({ id: 'r1', ok: true, result: 1, _meta: meta }))
    await client.sendRequest('worktree.list', { repo: 'a' }, { timeoutMs: 5 })
    await client.sendRequest('status.get')
    expect(sent).toEqual([
      { method: 'worktree.list', params: { repo: 'a' }, options: { timeoutMs: 5 } },
      { method: 'status.get', params: undefined, options: undefined }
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- the reader sends these params
      const { replyId, offset } = sent.params as { replyId: string; offset: number }
      // The first reply is freed after its first part; the second one is read to the end.
      return replyId === 'reply-0' && offset > 0 ? gone : part(reply, sent)
    })
    expect(await client.sendRequest('worktree.ps', { limit: 10 })).toEqual(JSON.parse(reply))
    expect(methods().filter((method) => method === 'rpc.callInParts')).toHaveLength(2)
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
    const { client, sent, methods } = desktop((request) =>
      request.method === 'rpc.callInParts' ? { id: 'r1', ok: false, error, _meta: meta } : whole
    )
    expect(await client.sendRequest('worktree.ps', { limit: 10 }, { timeoutMs: 5 })).toBe(whole)
    expect(sent[1]).toEqual({
      method: 'worktree.ps',
      params: { limit: 10 },
      options: { timeoutMs: 5 }
    })
    // It does not ask the same desktop twice.
    await client.sendRequest('worktree.ps', { limit: 10 })
    expect(methods()).toEqual(['rpc.callInParts', 'worktree.ps', 'worktree.ps'])
    // After a reconnect the desktop may have been updated.
    client.connectionChanged()
    await client.sendRequest('worktree.ps', { limit: 10 })
    expect(methods().slice(3)).toEqual(['rpc.callInParts', 'worktree.ps'])
  })

  it('passes any other failure through', async () => {
    const failure: RpcResponse = {
      id: 'r1',
      ok: false,
      error: { code: 'runtime_busy', message: 'busy' },
      _meta: meta
    }
    const { client, methods } = desktop(() => failure)
    expect(await client.sendRequest('worktree.ps', { limit: 10 })).toBe(failure)
    expect(methods()).toEqual(['rpc.callInParts'])
  })
})
