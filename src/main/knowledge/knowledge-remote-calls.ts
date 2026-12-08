import { randomUUID } from 'node:crypto'
import {
  knowledgeRemoteChunkSchema,
  knowledgeRemoteOperationSchema,
  knowledgeRemoteResponseSchema,
  type KnowledgeRemoteChunk,
  type KnowledgeRemoteDescriptor,
  type KnowledgeRemoteOperation
} from '../../shared/knowledge/knowledge-remote-protocol'
import {
  RemoteKnowledgeTransfer,
  remoteKnowledgeBytes,
  remoteKnowledgeChunk,
  remoteKnowledgeDigest
} from './knowledge-remote-transfer'

export type KnowledgeRemoteCallContext = Pick<
  KnowledgeRemoteDescriptor,
  'dispatchId' | 'rootDispatchId' | 'conversationId' | 'peerRunId'
> & {
  peerFingerprint: string
  route?: KnowledgeRemoteDescriptor['route']
  runtimeEpoch?: string
  origin?: KnowledgeRemoteDescriptor['origin']
  memoryFlush?: KnowledgeRemoteDescriptor['memoryFlush']
  assertCurrent: () => void
  revalidate?: () => Promise<void>
  signal?: AbortSignal
}
type PendingCall = {
  context: KnowledgeRemoteCallContext
  descriptor: KnowledgeRemoteDescriptor
  request: Buffer
  response: RemoteKnowledgeTransfer
  responseBytes: number
  finish: (error: Error | null, value?: unknown) => void
}

export class KnowledgeRemoteCalls {
  private readonly calls = new Map<string, PendingCall>()
  private bytes = 0
  private stopped = false

  constructor(
    private readonly wake: () => void,
    private readonly watch?: (context: KnowledgeRemoteCallContext, revoke: () => void) => () => void
  ) {}

  submit(
    operation: KnowledgeRemoteOperation,
    context: KnowledgeRemoteCallContext
  ): Promise<unknown> {
    if (this.stopped) {
      throw new Error('Remote Knowledge host has stopped')
    }
    context.assertCurrent()
    context.signal?.throwIfAborted()
    const request = remoteKnowledgeBytes(knowledgeRemoteOperationSchema.parse(operation))
    if (this.calls.size >= 32 || this.bytes + request.length > 32 * 1024 * 1024) {
      throw new Error('Too many pending remote Knowledge calls')
    }
    const callId = randomUUID()
    return new Promise((resolve, reject) => {
      const finish = (error: Error | null, value?: unknown) => {
        const pending = this.calls.get(callId)
        if (!pending || !this.calls.delete(callId)) {
          return
        }
        this.bytes -= request.length + pending.responseBytes
        clearTimeout(timeout)
        stopWatching?.()
        context.signal?.removeEventListener('abort', aborted)
        if (error) {
          reject(error)
        } else {
          resolve(value)
        }
      }
      const aborted = () =>
        finish(
          new Error(
            'Remote Knowledge call was interrupted; inspect the original write request before retrying'
          )
        )
      const timeout = setTimeout(
        () =>
          finish(
            new Error(
              'Remote Knowledge call timed out; inspect the original write request before retrying'
            )
          ),
        120_000
      )
      timeout.unref()
      let stopWatching: (() => void) | undefined
      this.calls.set(callId, {
        context,
        descriptor: {
          callId,
          route: context.route ?? 'remote-owned',
          runtimeEpoch: context.runtimeEpoch,
          origin: context.origin,
          memoryFlush: context.memoryFlush,
          dispatchId: context.dispatchId,
          rootDispatchId: context.rootDispatchId,
          conversationId: context.conversationId,
          peerRunId: context.peerRunId,
          total: request.length,
          sha256: remoteKnowledgeDigest(request)
        },
        request,
        response: new RemoteKnowledgeTransfer(),
        responseBytes: 0,
        finish
      })
      this.bytes += request.length
      try {
        stopWatching = this.watch?.(context, aborted)
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)))
      }
      if (!this.calls.has(callId)) {
        stopWatching?.()
        return
      }
      context.signal?.addEventListener('abort', aborted, { once: true })
      if (context.signal?.aborted) {
        aborted()
      } else {
        this.wake()
      }
    })
  }

  list(
    peerFingerprint: string,
    scope?: { route: KnowledgeRemoteDescriptor['route']; rootDispatchId?: string }
  ): KnowledgeRemoteDescriptor[] {
    const result: KnowledgeRemoteDescriptor[] = []
    let bytes = 2
    for (const call of this.calls.values()) {
      if (
        call.context.peerFingerprint !== peerFingerprint ||
        (scope && call.descriptor.route !== scope.route) ||
        (scope?.rootDispatchId && call.descriptor.rootDispatchId !== scope.rootDispatchId)
      ) {
        continue
      }
      try {
        call.context.assertCurrent()
        const size = Buffer.byteLength(JSON.stringify(call.descriptor), 'utf8') + 1
        if (bytes + size > 128 * 1024) {
          break
        }
        bytes += size
        result.push(call.descriptor)
      } catch (error) {
        call.finish(error instanceof Error ? error : new Error(String(error)))
      }
    }
    return result
  }

  async revalidate(peerFingerprint: string, callId: string): Promise<void> {
    const call = this.current(peerFingerprint, callId)
    try {
      await call.context.revalidate?.()
      this.current(peerFingerprint, callId)
    } catch (error) {
      call.finish(error instanceof Error ? error : new Error(String(error)))
      throw error
    }
  }

  read(peerFingerprint: string, callId: string, offset: number): KnowledgeRemoteChunk {
    return remoteKnowledgeChunk(this.current(peerFingerprint, callId).request, offset)
  }

  respond(
    peerFingerprint: string,
    callId: string,
    chunk: KnowledgeRemoteChunk
  ): { offset: number; complete: boolean } {
    const call = this.current(peerFingerprint, callId)
    const parsed = knowledgeRemoteChunkSchema.parse(chunk)
    if (call.responseBytes === 0) {
      if (this.bytes + parsed.total > 32 * 1024 * 1024) {
        throw new Error('Too many pending remote Knowledge response bytes')
      }
      call.responseBytes = parsed.total
      this.bytes += parsed.total
    }
    const bytes = call.response.accept(parsed)
    if (!bytes) {
      return { offset: call.response.offset, complete: false }
    }
    const response = knowledgeRemoteResponseSchema.parse(JSON.parse(bytes.toString('utf8')))
    call.context.assertCurrent()
    call.finish(
      response.ok ? null : new Error(response.error),
      response.ok ? response.value : undefined
    )
    return { offset: bytes.length, complete: true }
  }

  status(peerFingerprint: string, callId: string): { offset: number } {
    return { offset: this.current(peerFingerprint, callId).response.offset }
  }

  reject(peerFingerprint: string, callId: string, error: string): { rejected: true } {
    const call = this.calls.get(callId)
    if (!call || call.context.peerFingerprint !== peerFingerprint) {
      throw new Error('Remote Knowledge call was not found for this paired home')
    }
    call.finish(new Error(error.slice(0, 4096)))
    return { rejected: true }
  }

  private current(peerFingerprint: string, callId: string): PendingCall {
    const call = this.calls.get(callId)
    if (!call || call.context.peerFingerprint !== peerFingerprint) {
      throw new Error('Remote Knowledge call was not found for this paired home')
    }
    call.context.assertCurrent()
    return call
  }

  dispose(): void {
    this.stopped = true
    for (const call of this.calls.values()) {
      call.finish(
        new Error(
          'Remote Knowledge host stopped; inspect the original write request before retrying'
        )
      )
    }
  }
}
