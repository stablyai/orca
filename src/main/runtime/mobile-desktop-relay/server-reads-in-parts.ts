import { assertJsonTextStructureWithinLimits } from '../../../shared/json-stream/json-text-structure-limit'
import { REMOTE_RUNTIME_REPLY_JSON_STRUCTURE_LIMITS } from '../../../shared/remote-runtime/requests/remote-runtime-request-frames'
import { readRuntimeRpcStagedReply } from '../../../shared/remote-runtime/requests/runtime-rpc-staged-reply-read'
import type {
  RuntimeRpcFailure,
  RuntimeRpcResponse
} from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  RUNTIME_RPC_CALL_IN_PARTS_METHOD,
  RUNTIME_RPC_READ_STAGED_REPLY_METHOD,
  RUNTIME_RPC_REPLY_IN_PARTS_CODE,
  RUNTIME_RPC_REPLY_TOO_LARGE_CODE,
  RUNTIME_RPC_STAGED_REPLY_PART_CHARS,
  RuntimeRpcStagedReplyHandleSchema,
  type RuntimeRpcStagedReplyPart
} from '../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import type { MobileDesktopRelayCallOptions } from './mobile-desktop-relay-hosts'

// After a reply read in parts, the server's next read waits 2 s per part (about 56 s at 7,500 rows).
const FLOOR_MS_PER_PART = 2_000
// One deadline for all parts: 32M chars arrive in time above about 2 Mbit/s.
const PARTS_DEADLINE_MS = 120_000
const REFUSAL_BACKOFF_MS = 60_000
// The phone's cap on a joined reply, so the desktop keeps no rows it could not hand on.
const MAX_JOINED_CHARS = 32 * 1024 * 1024
// One 4 MiB reply frame's token density (512K), scaled 8x for the 32M-char joined reply (4M tokens).
const JOINED_REPLY_LIMITS = {
  structuralTokens: 8 * REMOTE_RUNTIME_REPLY_JSON_STRUCTURE_LIMITS.structuralTokens,
  nestingDepth: REMOTE_RUNTIME_REPLY_JSON_STRUCTURE_LIMITS.nestingDepth
}

export type ServerCall = (
  method: string,
  params: unknown,
  options?: MobileDesktopRelayCallOptions
) => Promise<RuntimeRpcResponse<unknown>>

/** One server's row reads; `floor` waits out the spacing after a large read. */
export type ServerRowReader = ((
  method: 'worktree.ps',
  params: unknown
) => Promise<RuntimeRpcResponse<unknown>>) & { floor: () => Promise<void> }

type ServerReads = {
  runtimeId: string | null
  // The server predates rpc.callInParts: it is asked plainly until it restarts.
  plainOnly: boolean
  // Parts of its last reply read in parts; 0 once it answers in one reply.
  parts: number
  floorAt: number
  refusal: RuntimeRpcFailure | null
  refusedUntil: number
  queue: Promise<unknown>
  // Aborted when the server is forgotten: a floor wait ends and no read is sent.
  retired: AbortController
  // Waiting for the next read to land, then for the fetch that sent it to end (the next fetch starts).
  afterRead: Set<() => void>
  afterFetch: Set<() => void>
}

function release(waiting: Set<() => void>): void {
  const pending = [...waiting]
  waiting.clear()
  for (const resolve of pending) {
    resolve()
  }
}

function jittered(ms: number): number {
  return ms * (0.8 + Math.random() * 0.4)
}

function assertActive(server: ServerReads): void {
  if (server.retired.signal.aborted) {
    throw new Error('The server was removed.')
  }
}

function remainingTimeout(
  deadline: number | undefined,
  message = 'Timed out waiting for the server.'
): MobileDesktopRelayCallOptions | undefined {
  if (deadline === undefined) {
    return undefined
  }
  const left = deadline - performance.now()
  if (left <= 0) {
    throw new Error(message)
  }
  return { timeoutMs: left }
}

function parseJoinedReply(text: string): unknown {
  assertJsonTextStructureWithinLimits(text, JOINED_REPLY_LIMITS)
  return JSON.parse(text)
}

/** Reads paired servers' rows through rpc.callInParts, one read per server at a time. */
export class ServerReadsInParts {
  private readonly servers = new Map<string, ServerReads>()

  constructor(private readonly refusalBackoffMs = REFUSAL_BACKOFF_MS) {}

  /** `timeoutMs` is the caller's: it bounds the wrapper call and any plain resend together. */
  forServer(environmentId: string, call: ServerCall, timeoutMs?: number): ServerRowReader {
    const server = this.serverFor(environmentId)
    const read = (method: 'worktree.ps', params: unknown) => {
      const reply = server.queue
        .then(() => this.read(server, call, method, params, timeoutMs))
        .finally(() => {
          for (const resolve of server.afterRead) {
            server.afterFetch.add(resolve)
          }
          server.afterRead.clear()
        })
      server.queue = reply.catch(() => undefined)
      return reply
    }
    // Not cut short by any caller: the read sent after it is the trailing read for changes heard meanwhile.
    const floor = async () => {
      release(server.afterFetch)
      const wait = server.floorAt - performance.now()
      const { signal } = server.retired
      if (wait > 0 && !signal.aborted) {
        await new Promise<void>((resolve) => {
          const done = (): void => {
            clearTimeout(timer)
            signal.removeEventListener('abort', done)
            resolve()
          }
          const timer = setTimeout(done, wait)
          signal.addEventListener('abort', done)
        })
      }
    }
    return Object.assign(read, { floor })
  }

  /** A read now would wait out its floor, so the rows held are the answer. */
  deferred(environmentId: string): boolean {
    return (this.servers.get(environmentId)?.floorAt ?? 0) > performance.now()
  }

  /** Settles once the fetch behind this server's next read ends, `done` settles, or the server is forgotten. */
  afterNextFetch(environmentId: string, done?: Promise<unknown>): Promise<void> {
    const server = this.servers.get(environmentId)
    if (!server) {
      return done
        ? done.then(
            () => undefined,
            () => undefined
          )
        : Promise.resolve()
    }
    return new Promise((resolve) => {
      const finish = (): void => {
        server.afterRead.delete(finish)
        server.afterFetch.delete(finish)
        resolve()
      }
      server.afterRead.add(finish)
      done?.then(finish, finish)
    })
  }

  forget(environmentId: string): void {
    const server = this.servers.get(environmentId)
    if (server) {
      server.retired.abort()
      release(server.afterRead)
      release(server.afterFetch)
    }
    this.servers.delete(environmentId)
  }

  forgetAllBut(kept: ReadonlySet<string>): void {
    for (const environmentId of this.servers.keys()) {
      if (!kept.has(environmentId)) {
        this.forget(environmentId)
      }
    }
  }

  private serverFor(environmentId: string): ServerReads {
    const held = this.servers.get(environmentId)
    if (held) {
      return held
    }
    const server: ServerReads = {
      runtimeId: null,
      plainOnly: false,
      parts: 0,
      floorAt: 0,
      refusal: null,
      refusedUntil: 0,
      queue: Promise.resolve(),
      retired: new AbortController(),
      afterRead: new Set(),
      afterFetch: new Set()
    }
    this.servers.set(environmentId, server)
    return server
  }

  private async read(
    server: ServerReads,
    call: ServerCall,
    method: string,
    params: unknown,
    timeoutMs: number | undefined
  ): Promise<RuntimeRpcResponse<unknown>> {
    assertActive(server)
    if (server.refusal && server.refusedUntil > performance.now()) {
      return server.refusal
    }
    const callerDeadline = timeoutMs === undefined ? undefined : performance.now() + timeoutMs
    let plainFallback: RuntimeRpcResponse<unknown> | undefined
    if (server.plainOnly) {
      const plain = await call(method, params)
      if (
        !plain.ok &&
        plain.error.code === RUNTIME_RPC_REPLY_TOO_LARGE_CODE &&
        this.resetIfRestarted(server, plain._meta?.runtimeId)
      ) {
        plainFallback = plain
      } else {
        return this.settle(server, plain)
      }
    }
    assertActive(server)
    let first: RuntimeRpcResponse<unknown>
    try {
      first = await call(
        RUNTIME_RPC_CALL_IN_PARTS_METHOD,
        { method, params },
        plainFallback ? remainingTimeout(callerDeadline) : undefined
      )
    } catch (error) {
      this.setFloor(server)
      throw error
    }
    if (first.ok) {
      server.parts = 0
      return this.settle(server, first)
    }
    if (
      (first.error.code === 'method_not_found' || first.error.code === 'forbidden') &&
      first.error.message.includes(RUNTIME_RPC_CALL_IN_PARTS_METHOD)
    ) {
      server.plainOnly = true
      server.runtimeId = first._meta?.runtimeId ?? server.runtimeId
      if (plainFallback) {
        return this.settle(server, plainFallback)
      }
      assertActive(server)
      return this.settle(server, await call(method, params, remainingTimeout(callerDeadline)))
    }
    if (first.error.code !== RUNTIME_RPC_REPLY_IN_PARTS_CODE) {
      if (first.error.code !== RUNTIME_RPC_REPLY_TOO_LARGE_CODE) {
        this.setFloor(server)
      }
      return this.settle(server, first)
    }
    const handle = RuntimeRpcStagedReplyHandleSchema.safeParse(first.error.data)
    const parts = handle.success
      ? (handle.data.partOffsets?.length ??
        Math.ceil(handle.data.length / RUNTIME_RPC_STAGED_REPLY_PART_CHARS))
      : 1
    const deadline = performance.now() + PARTS_DEADLINE_MS
    try {
      const reply = await readRuntimeRpcStagedReply(
        first,
        async (part) => {
          assertActive(server)
          const options = remainingTimeout(deadline, 'The reply did not arrive in time.')
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader checks each part's text before using it.
          return call(RUNTIME_RPC_READ_STAGED_REPLY_METHOD, part, options) as Promise<
            RuntimeRpcResponse<RuntimeRpcStagedReplyPart>
          >
        },
        {
          code: RUNTIME_RPC_REPLY_IN_PARTS_CODE,
          maxLength: MAX_JOINED_CHARS,
          parse: parseJoinedReply
        }
      )
      return this.settle(server, reply)
    } catch (error) {
      if (server.retired.signal.aborted || performance.now() < deadline) {
        throw error
      }
      const message = 'The reply did not arrive in time.'
      return this.settle(server, {
        id: first.id,
        ok: false,
        error: { code: RUNTIME_RPC_REPLY_TOO_LARGE_CODE, message },
        ...(first._meta ? { _meta: first._meta } : {})
      })
    } finally {
      server.parts = parts
      this.setFloor(server, parts)
    }
  }

  private setFloor(server: ServerReads, parts = server.parts): void {
    if (parts > 0 && !server.retired.signal.aborted) {
      server.floorAt = performance.now() + jittered(FLOOR_MS_PER_PART * parts)
    }
  }

  private resetIfRestarted(server: ServerReads, runtimeId: string | null | undefined): boolean {
    if (!runtimeId || !server.runtimeId || runtimeId === server.runtimeId) {
      return false
    }
    Object.assign(server, { runtimeId, plainOnly: false, parts: 0, refusal: null, refusedUntil: 0 })
    return true
  }

  private settle(
    server: ServerReads,
    response: RuntimeRpcResponse<unknown>
  ): RuntimeRpcResponse<unknown> {
    // A reply naming another runtime is a restart: probe the wrapper again and drop the refusal.
    const runtimeId = response._meta?.runtimeId
    if (!this.resetIfRestarted(server, runtimeId)) {
      server.runtimeId = runtimeId ?? server.runtimeId
    }
    if (response.ok) {
      server.refusal = null
    } else if (response.error.code === RUNTIME_RPC_REPLY_TOO_LARGE_CODE) {
      server.refusal = response
      server.refusedUntil = performance.now() + jittered(this.refusalBackoffMs)
    }
    return response
  }
}
