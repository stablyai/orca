import { randomUUID } from 'node:crypto'
import {
  RUNTIME_RPC_CALL_IN_PARTS_METHOD,
  RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
  RUNTIME_RPC_REPLY_IN_PARTS_CODE,
  RUNTIME_RPC_REPLY_STAGED_CODE,
  RUNTIME_RPC_MAX_STAGED_REPLY_BYTES,
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY,
  RUNTIME_RPC_STAGED_REPLY_PART_CHARS,
  RuntimeRpcCallInPartsParamsSchema,
  RuntimeRpcReadStagedReplyParamsSchema,
  type RuntimeRpcStagedReplyHandle
} from '../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { RuntimeCapability } from '../../../../shared/remote-runtime/protocol/protocol-version'
import type { RpcEnvelopeMeta, RpcRequest, RpcResponse } from '../core'
import { errorResponse, successResponse } from '../responses/rpc-response'

const MAX_STAGED_BYTES = 2 * RUNTIME_RPC_MAX_STAGED_REPLY_BYTES
// A client reads parts back to back; an abandoned reply is dropped after this idle time.
const STAGED_REPLY_IDLE_MS = 60_000

// Caller-read replies and desktop diffs each allow a few concurrent readers per device.
const MAX_READERS_PER_DEVICE_PER_KIND = 4

/** The socket a request arrived on. Only its identity is used: its close frees what its caller was reading. */
export type CallerSocket = { readonly readyState: number }

export type StagedReply = {
  deviceId: string
  text: string
  bytes: number
  timer: NodeJS.Timeout
  callerSocket?: CallerSocket
  callerRead?: true
  gitDiff?: true
}

type ReplyStager = (response: string, bytes: number) => RpcResponse | null

export type AdmittedRpcRequest = {
  request: RpcRequest
  /** The request as a relay forwards it to a server: the wrapped request, never the wrapper. */
  rawMessage: string
  stager: (
    clientCapabilities: readonly RuntimeCapability[] | undefined,
    delegatedMobile: boolean,
    signal: AbortSignal | undefined,
    /** The socket that asked; its close frees a reply the caller was reading. */
    socket: CallerSocket | undefined,
    stagedDiff?: boolean
  ) => ReplyStager | undefined
}

/** The request an `rpc.callInParts` request wraps; null for any other request, 'invalid' for a malformed one. */
export function wrappedCallInPartsRequest(request: RpcRequest): RpcRequest | 'invalid' | null {
  if (request.method !== RUNTIME_RPC_CALL_IN_PARTS_METHOD) {
    return null
  }
  const wrapped = RuntimeRpcCallInPartsParamsSchema.safeParse(request.params)
  if (
    !wrapped.success ||
    wrapped.data.method === RUNTIME_RPC_CALL_IN_PARTS_METHOD ||
    wrapped.data.method === RUNTIME_RPC_READ_STAGED_REPLY_METHOD
  ) {
    return 'invalid'
  }
  // Why: everything after this sees an ordinary request, so routing, permissions and relays apply to the wrapped method.
  const { params: _wrapper, ...envelope } = request
  return {
    ...envelope,
    method: wrapped.data.method,
    ...(wrapped.data.params === undefined ? {} : { params: wrapped.data.params })
  }
}

/** Delegated phones arrive via a desktop relay that intercepts rpc.readStagedReply locally; never stage for them. */
export function effectiveStagedReplyCapabilities(
  capabilities: readonly RuntimeCapability[] | undefined,
  delegatedMobile: boolean
): readonly RuntimeCapability[] | undefined {
  return delegatedMobile && capabilities
    ? capabilities.filter((capability) => capability !== RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY)
    : capabilities
}

/** Replies too large for one frame, held until the paired device that asked reads them in parts. */
export class RuntimeRpcStagedReplies {
  private readonly replies = new Map<string, StagedReply>()
  private stagedBytes = 0

  constructor(private readonly runtimeId: () => string) {}

  stage(
    deviceId: string,
    text: string,
    bytes: number,
    caller?: { socket: CallerSocket | undefined; gitDiff?: true }
  ): RuntimeRpcStagedReplyHandle | null {
    if (
      bytes > RUNTIME_RPC_MAX_STAGED_REPLY_BYTES ||
      (caller?.gitDiff && !this.fitsGitDiffBudget(deviceId, bytes))
    ) {
      return null
    }
    const callerRead = caller && !caller.gitDiff
    const displaced = callerRead ? this.displacedByCallerRead(deviceId) : []
    const freed = displaced.reduce((sum, [, reply]) => sum + reply.bytes, 0)
    // Checked first: a reply that still would not fit must not cost the device one it is reading.
    if (this.stagedBytes - freed + bytes > MAX_STAGED_BYTES) {
      return null
    }
    for (const [replyId] of displaced) {
      this.drop(replyId)
    }
    const replyId = randomUUID()
    this.replies.set(replyId, {
      deviceId,
      text,
      bytes,
      timer: this.expiry(replyId),
      ...(callerRead ? { callerRead: true as const } : {}),
      ...(caller?.gitDiff ? { gitDiff: true as const } : {}),
      ...(caller?.socket ? { callerSocket: caller.socket } : {})
    })
    this.stagedBytes += bytes
    const partOffsets = computeStagedReplyPartOffsets(text)
    return {
      replyId,
      length: text.length,
      ...(partOffsets.length > 1 ? { partOffsets } : {})
    }
  }

  /** The part at `offset`, or null when this device has no such reply; the last part frees it. */
  read(deviceId: string, replyId: string, offset: number): string | null {
    const reply = this.replies.get(replyId)
    if (!reply || reply.deviceId !== deviceId || offset < 0 || offset >= reply.text.length) {
      return null
    }
    let end = Math.min(offset + RUNTIME_RPC_STAGED_REPLY_PART_CHARS, reply.text.length)
    // Keep a surrogate pair in one part so each part is well-formed text.
    if (end < reply.text.length && isHighSurrogate(reply.text.charCodeAt(end - 1))) {
      end -= 1
    }
    const part = reply.text.slice(offset, end)
    if (end === reply.text.length) {
      this.drop(replyId)
    } else {
      reply.timer.refresh()
      // Keep the map in least-recently-read order, so room is made from the reply longest untouched.
      this.replies.delete(replyId)
      this.replies.set(replyId, reply)
    }
    return part
  }

  /**
   * For a request sent through `rpc.callInParts`: keeps an oversize reply whatever the socket
   * advertises and answers `reply_in_parts`, a code no app version reads on the caller's behalf.
   */
  callerReadStager(
    requestId: string,
    deviceId: string,
    socket: CallerSocket | undefined,
    signal: AbortSignal | undefined
  ): ReplyStager {
    return (response, bytes) => {
      const handle = signal?.aborted ? null : this.stage(deviceId, response, bytes, { socket })
      return handle
        ? errorResponse(
            requestId,
            this.meta(),
            RUNTIME_RPC_REPLY_IN_PARTS_CODE,
            `The result is too large for one reply; read it with ${RUNTIME_RPC_READ_STAGED_REPLY_METHOD}.`,
            handle
          )
        : null
    }
  }

  /** Frees what a closed socket's caller was reading: it restarts the request on its next socket. */
  dropSocket(socket: CallerSocket): void {
    for (const [replyId, reply] of this.replies) {
      if (reply.callerSocket === socket) {
        this.drop(replyId)
      }
    }
  }

  /**
   * Answers a part read, or a malformed `rpc.callInParts`, itself (null). Otherwise the request to
   * run, which for `rpc.callInParts` is the one it wraps, and how its reply is kept if oversize.
   */
  admit(
    request: RpcRequest,
    rawMessage: string,
    deviceId: string,
    reply: (response: string) => void
  ): AdmittedRpcRequest | null {
    if (this.answerRead(request, deviceId, reply)) {
      return null
    }
    const wrapped = wrappedCallInPartsRequest(request)
    if (wrapped === 'invalid') {
      const message = 'Invalid request to run in parts'
      reply(JSON.stringify(errorResponse(request.id, this.meta(), 'invalid_argument', message)))
      return null
    }
    const admitted = wrapped ?? request
    return {
      request: admitted,
      rawMessage: wrapped ? JSON.stringify(wrapped) : rawMessage,
      stager: (clientCapabilities, delegatedMobile, signal, socket, stagedDiff) =>
        // A delegated phone's part reads stop at its desktop, so its reply is never kept here.
        wrapped && !delegatedMobile
          ? this.callerReadStager(admitted.id, deviceId, socket, signal)
          : this.stagerFor(
              clientCapabilities,
              admitted.id,
              deviceId,
              signal,
              stagedDiff ? { socket } : undefined
            )
    }
  }

  /** For a client that reads parts: keeps an oversize reply and answers `reply_staged` naming it. */
  stagerFor(
    clientCapabilities: readonly RuntimeCapability[] | undefined,
    requestId: string,
    deviceId: string,
    // A caller whose socket closed can't read parts, so its reply isn't kept.
    signal: AbortSignal | undefined,
    gitDiff?: { socket: CallerSocket | undefined }
  ): ReplyStager | undefined {
    if (!clientCapabilities?.includes(RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY)) {
      return undefined
    }
    const caller = gitDiff && { socket: gitDiff.socket, gitDiff: true as const }
    return (response, bytes) => {
      const handle = signal?.aborted ? null : this.stage(deviceId, response, bytes, caller)
      return handle
        ? errorResponse(
            requestId,
            this.meta(),
            RUNTIME_RPC_REPLY_STAGED_CODE,
            `The result is too large for one reply; read it with ${RUNTIME_RPC_READ_STAGED_REPLY_METHOD}.`,
            handle
          )
        : null
    }
  }

  /** Answers a part read; false when the request is some other method. */
  answerRead(request: RpcRequest, deviceId: string, reply: (response: string) => void): boolean {
    if (request.method !== RUNTIME_RPC_READ_STAGED_REPLY_METHOD) {
      return false
    }
    const params = RuntimeRpcReadStagedReplyParamsSchema.safeParse(request.params)
    const text = params.success
      ? this.read(deviceId, params.data.replyId, params.data.offset)
      : null
    const response =
      text === null
        ? errorResponse(
            request.id,
            this.meta(),
            'not_found',
            'That staged reply is gone. Run the command again.'
          )
        : successResponse(request.id, this.meta(), { text })
    reply(JSON.stringify(response))
    return true
  }

  // Leave room for one maximum-size non-diff reply, without displacing an active reader.
  private fitsGitDiffBudget(deviceId: string, bytes: number): boolean {
    let count = 0
    let total = bytes
    for (const reply of this.replies.values()) {
      if (reply.gitDiff) {
        total += reply.bytes
        if (reply.deviceId === deviceId) {
          count++
        }
      }
    }
    return (
      count < MAX_READERS_PER_DEVICE_PER_KIND &&
      total <= MAX_STAGED_BYTES - RUNTIME_RPC_MAX_STAGED_REPLY_BYTES
    )
  }

  /** The device's replies longest unread that one more would push past its cap. */
  private displacedByCallerRead(deviceId: string): [string, StagedReply][] {
    const held = [...this.replies].filter(
      ([, reply]) => reply.callerRead && reply.deviceId === deviceId
    )
    const excess = held.length - (MAX_READERS_PER_DEVICE_PER_KIND - 1)
    return held.slice(0, Math.max(0, excess))
  }

  private meta(): RpcEnvelopeMeta {
    return { runtimeId: this.runtimeId() }
  }

  private expiry(replyId: string): NodeJS.Timeout {
    const timer = setTimeout(() => this.drop(replyId), STAGED_REPLY_IDLE_MS)
    timer.unref?.()
    return timer
  }

  private drop(replyId: string): void {
    const reply = this.replies.get(replyId)
    if (reply) {
      clearTimeout(reply.timer)
      this.replies.delete(replyId)
      this.stagedBytes -= reply.bytes
    }
  }
}

function computeStagedReplyPartOffsets(text: string): number[] {
  const offsets: number[] = []
  let offset = 0
  while (offset < text.length) {
    offsets.push(offset)
    let end = Math.min(offset + RUNTIME_RPC_STAGED_REPLY_PART_CHARS, text.length)
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) {
      end -= 1
    }
    if (end <= offset) {
      break
    }
    offset = end
  }
  return offsets
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}
