import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  RuntimeRpcStagedReplies,
  wrappedCallInPartsRequest,
  type CallerSocket
} from './runtime-rpc-staged-replies'
import type { RpcRequest } from '../core'
import { readRuntimeRpcStagedReply } from '../../../../shared/remote-runtime/requests/runtime-rpc-staged-reply-read'
import {
  RUNTIME_RPC_MAX_STAGED_REPLY_BYTES,
  RUNTIME_RPC_STAGED_REPLY_PART_CHARS
} from '../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'

describe('staged RPC replies', () => {
  it('hands the asking device back the exact reply, and no other device', async () => {
    const replies = new RuntimeRpcStagedReplies(() => 'rt')
    // A surrogate pair straddles the first part boundary; quotes and escapes ride along.
    const reply = (data: string) => ({
      id: 'r1',
      ok: true as const,
      result: { data },
      _meta: { runtimeId: 'rt' }
    })
    const prefix = JSON.stringify(reply('')).indexOf('""') + 1
    const pad = 'a'.repeat(RUNTIME_RPC_STAGED_REPLY_PART_CHARS - 1 - prefix)
    const original = reply(`${pad}😀"\\\n${'b'.repeat(RUNTIME_RPC_STAGED_REPLY_PART_CHARS)}`)
    const text = JSON.stringify(original)
    expect(text.charCodeAt(RUNTIME_RPC_STAGED_REPLY_PART_CHARS - 1)).toBe(0xd83d)
    const handle = replies.stage('phone-a', text, Buffer.byteLength(text))!

    expect(replies.read('phone-b', handle.replyId, 0)).toBeNull()
    const staged = {
      id: 'r1',
      ok: false as const,
      error: { code: 'reply_staged', message: '', data: handle }
    }
    const read = await readRuntimeRpcStagedReply(staged, async ({ replyId, offset }) => {
      const part = replies.read('phone-a', replyId, offset)
      expect(part).not.toBeNull()
      expect(part!.isWellFormed()).toBe(true)
      return { id: 'p', ok: true, result: { text: part! }, _meta: { runtimeId: 'rt' } }
    })

    expect(read).toEqual(original)
    expect(replies.read('phone-a', handle.replyId, 0)).toBeNull()
  })

  it('bounds concurrent staged part reads to at most 2 in flight so relay queues stay under cap', async () => {
    const replies = new RuntimeRpcStagedReplies(() => 'rt')
    const original = {
      id: 'r2',
      ok: true as const,
      result: { data: 'a'.repeat(RUNTIME_RPC_STAGED_REPLY_PART_CHARS * 7) },
      _meta: { runtimeId: 'rt' }
    }
    const text = JSON.stringify(original)
    const handle = replies.stage('phone-a', text, Buffer.byteLength(text))!
    expect(handle.partOffsets?.length).toBeGreaterThanOrEqual(7)

    let inFlight = 0
    let peakInFlight = 0
    const read = await readRuntimeRpcStagedReply(
      { id: 'r2', ok: false, error: { code: 'reply_staged', message: '', data: handle } },
      async ({ replyId, offset }) => {
        inFlight += 1
        peakInFlight = Math.max(peakInFlight, inFlight)
        await Promise.resolve()
        const part = replies.read('phone-a', replyId, offset)!
        inFlight -= 1
        return { id: 'p', ok: true, result: { text: part }, _meta: { runtimeId: 'rt' } }
      }
    )

    expect(read).toEqual(original)
    expect(peakInFlight).toBe(2)
  })
})

describe('a reply its caller reads in parts itself', () => {
  afterEach(() => vi.useRealTimers())

  const text = (fill: string) =>
    JSON.stringify({ id: 'r1', ok: true, result: { data: fill.repeat(2_500_000) } })
  const stageFor = (
    replies: RuntimeRpcStagedReplies,
    socket: CallerSocket | undefined,
    fill = 'a',
    deviceId = 'phone-a'
  ) => {
    const reply = text(fill)
    const handle = replies.stage(deviceId, reply, Buffer.byteLength(reply), { socket })!
    return { reply, replyId: handle.replyId }
  }
  const socket1 = { readyState: 1 }
  const socket2 = { readyState: 1 }
  const request = (method: string, params?: unknown): RpcRequest => ({
    id: 'q1',
    authToken: '',
    method,
    ...(params === undefined ? {} : { params })
  })
  const readOverWire = (replies: RuntimeRpcStagedReplies, replyId: string, offset: number) => {
    let answer = ''
    replies.answerRead(request('rpc.readStagedReply', { replyId, offset }), 'phone-a', (json) => {
      answer = json
    })
    return JSON.parse(answer)
  }

  it('unwraps the request to run, and refuses one that is not a plain request', () => {
    expect(
      wrappedCallInPartsRequest({
        ...request('rpc.callInParts', { method: 'worktree.ps', params: { limit: 1 } }),
        executionHost: 'local'
      })
    ).toEqual({ ...request('worktree.ps', { limit: 1 }), executionHost: 'local' })
    for (const params of [
      undefined,
      { method: '' },
      { method: 'rpc.callInParts', params: { method: 'worktree.ps' } },
      { method: 'rpc.readStagedReply', params: { replyId: 'x', offset: 0 } }
    ]) {
      expect(wrappedCallInPartsRequest(request('rpc.callInParts', params))).toBe('invalid')
    }
  })

  it('admits a wrapped request as the request it wraps, and answers a malformed one itself', () => {
    const replies = new RuntimeRpcStagedReplies(() => 'rt')
    const answers: string[] = []
    const reply = (json: string) => answers.push(json)
    const plain = request('worktree.ps', { limit: 1 })
    const wrapper = request('rpc.callInParts', { method: 'worktree.ps', params: { limit: 1 } })

    expect(replies.admit(plain, 'as sent', 'phone-a', reply)).toMatchObject({
      request: plain,
      rawMessage: 'as sent'
    })
    const admitted = replies.admit(wrapper, JSON.stringify(wrapper), 'phone-a', reply)!
    expect(admitted.request).toEqual(plain)
    // A relay forwards this text to a server, which must see the plain request.
    expect(JSON.parse(admitted.rawMessage)).toEqual(plain)
    expect(answers).toEqual([])

    expect(replies.admit(request('rpc.callInParts', {}), '', 'phone-a', reply)).toBeNull()
    expect(JSON.parse(answers[0]!)).toMatchObject({
      id: 'q1',
      ok: false,
      error: { code: 'invalid_argument' }
    })
  })

  it('keeps a reply for the caller only when it asked to read parts and can reach them', () => {
    const replies = new RuntimeRpcStagedReplies(() => 'rt')
    const reply = text('a')
    const stagedCode = (wrapped: boolean, delegatedMobile: boolean) => {
      const sent = wrapped
        ? request('rpc.callInParts', { method: 'worktree.ps' })
        : request('worktree.ps')
      const stager = replies
        .admit(sent, '', 'phone-a', () => {})!
        .stager([], delegatedMobile, undefined, socket1)
      const answer = stager?.(reply, Buffer.byteLength(reply))
      return answer && !answer.ok ? answer.error.code : undefined
    }
    expect(stagedCode(true, false)).toBe('reply_in_parts')
    // No capability and no wrapper: the size limit answers reply_too_large, as before.
    expect(stagedCode(false, false)).toBeUndefined()
    // A phone relayed through another desktop cannot reach this host's parts.
    expect(stagedCode(true, true)).toBeUndefined()
  })

  it('serves parts in any order and more than once, then frees the reply with its last part', () => {
    const replies = new RuntimeRpcStagedReplies(() => 'rt')
    const { reply, replyId } = stageFor(replies, socket1)
    const part = RUNTIME_RPC_STAGED_REPLY_PART_CHARS

    expect(replies.read('phone-a', replyId, part)).toBe(reply.slice(part, 2 * part))
    expect(replies.read('phone-a', replyId, 0)).toBe(reply.slice(0, part))
    expect(replies.read('phone-a', replyId, part)).toBe(reply.slice(part, 2 * part))
    expect(replies.read('phone-a', replyId, 2 * part)).toBe(reply.slice(2 * part))
    // A late duplicate names a reply that is gone: the caller is told to run the request again.
    expect(readOverWire(replies, replyId, 0)).toMatchObject({
      ok: false,
      error: { code: 'not_found' }
    })
  })

  it('frees the reply when the socket that asked closes, and no other reply', () => {
    const replies = new RuntimeRpcStagedReplies(() => 'rt')
    const dropped = stageFor(replies, socket1)
    const otherSocket = stageFor(replies, socket2)
    const readByApp = replies.stage('phone-a', text('c'), 100)!

    replies.dropSocket(socket1)

    expect(readOverWire(replies, dropped.replyId, 0).error.code).toBe('not_found')
    expect(replies.read('phone-a', otherSocket.replyId, 0)).not.toBeNull()
    expect(replies.read('phone-a', readByApp.replyId, 0)).not.toBeNull()
  })

  it('frees a reply nobody reads for a minute', () => {
    vi.useFakeTimers()
    const replies = new RuntimeRpcStagedReplies(() => 'rt')
    const { replyId } = stageFor(replies, socket1)

    vi.advanceTimersByTime(59_000)
    expect(replies.read('phone-a', replyId, 0)).not.toBeNull()
    vi.advanceTimersByTime(59_000)
    expect(replies.read('phone-a', replyId, 0)).not.toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(readOverWire(replies, replyId, 0).error.code).toBe('not_found')
  })

  it('keeps a few replies per device, freeing the one longest unread', () => {
    const replies = new RuntimeRpcStagedReplies(() => 'rt')
    const held = ['a', 'b', 'c', 'd'].map((fill) => stageFor(replies, socket1, fill))
    const otherDevice = stageFor(replies, socket2, 'z', 'phone-b')
    // Reading the oldest makes the second the one longest unread.
    expect(replies.read('phone-a', held[0]!.replyId, 0)).not.toBeNull()

    const newest = stageFor(replies, socket1, 'e')

    expect(replies.read('phone-a', held[1]!.replyId, 0)).toBeNull()
    for (const kept of [held[0]!, held[2]!, held[3]!, newest]) {
      expect(replies.read('phone-a', kept.replyId, 0)).not.toBeNull()
    }
    expect(replies.read('phone-b', otherDevice.replyId, 0)).not.toBeNull()
  })

  it('keeps what a device is reading when its next reply would not fit the total budget', () => {
    const replies = new RuntimeRpcStagedReplies(() => 'rt')
    const held = [1, 2, 3, 4].map(() => replies.stage('phone-a', 'x', 10, { socket: socket1 })!)
    // Other clients fill the rest of the budget.
    replies.stage('cli-a', 'y', RUNTIME_RPC_MAX_STAGED_REPLY_BYTES)
    replies.stage('cli-b', 'y', RUNTIME_RPC_MAX_STAGED_REPLY_BYTES - 100)

    expect(replies.stage('phone-a', 'z', 1_000, { socket: socket1 })).toBeNull()
    expect(replies.read('phone-a', held[0]!.replyId, 0)).toBe('x')
  })
})
