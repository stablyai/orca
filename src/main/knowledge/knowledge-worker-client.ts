import type {
  KnowledgeWorkerAuthority,
  KnowledgeWorkerCall,
  KnowledgeWorkerRequest,
  KnowledgeWorkerResponse
} from '../../shared/knowledge/knowledge-worker-protocol'
import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../worker-threads/worker-thread-request-queue'

export type KnowledgeInvocationAuthority = Omit<KnowledgeWorkerAuthority, 'revocation'> & {
  assertCurrent: () => void
  signal?: AbortSignal
  revalidate?: () => Promise<void>
  watchRevocation?: (revoke: () => void) => () => void
}

export class KnowledgeWorkerClient {
  private readonly revocations = new Set<Int32Array>()
  private readonly queue = new WorkerThreadRequestQueue<
    KnowledgeWorkerRequest,
    KnowledgeWorkerResponse
  >({
    factory: () =>
      spawnWorkerThread(
        resolveWorkerThreadEntryPath(
          currentWorkerEntryLayout(__dirname),
          'knowledge-worker-entry.js'
        ),
        { name: 'orca-knowledge' }
      ),
    idleTeardownMs: 60_000,
    maxConsecutiveDeaths: 2,
    awaitRetirement: true,
    queueCap: {
      maxQueuedCalls: 100,
      describeFull: () => 'Knowledge has too many pending operations'
    },
    createUnavailableError: (message) =>
      new Error(
        `Knowledge worker unavailable: ${message}. A write may have landed; inspect or resume the original request ID.`
      ),
    describeTimeout: (ms) => `Knowledge operation timed out after ${ms}ms`,
    describeExit: (code) => `Knowledge worker exited with code ${code}`,
    describeCrashLoop: () => 'Knowledge worker exited repeatedly',
    onUnavailable: () => console.warn('[knowledge] storage worker unavailable')
  })

  async call(input: KnowledgeWorkerCall, host: KnowledgeInvocationAuthority): Promise<unknown> {
    host.assertCurrent()
    await host.revalidate?.()
    host.signal?.throwIfAborted()
    const flag = new Int32Array(new SharedArrayBuffer(4))
    const revoke = () => {
      Atomics.store(flag, 0, 1)
    }
    const stopWatching = host.watchRevocation?.(revoke)
    this.revocations.add(flag)
    host.signal?.addEventListener('abort', revoke, { once: true })
    try {
      const authority: KnowledgeWorkerAuthority = {
        audience: host.audience,
        writesEnabled: host.writesEnabled,
        expectedBinding: host.expectedBinding,
        expectedAccess: host.expectedAccess,
        memoryFlush: host.memoryFlush,
        revocation: flag.buffer
      }
      const response = await this.queue.dispatch(
        (id) => ({ ...input, authority, id }),
        60_000,
        host.signal
      )
      host.assertCurrent()
      await host.revalidate?.()
      if (Atomics.load(flag, 0) !== 0) {
        throw new Error(
          'Knowledge authority was revoked; inspect the original request before retrying a write'
        )
      }
      host.signal?.throwIfAborted()
      if (!response.ok) {
        throw new Error(response.error)
      }
      return response.value
    } finally {
      stopWatching?.()
      revoke()
      host.signal?.removeEventListener('abort', revoke)
      this.revocations.delete(flag)
    }
  }

  dispose(): void {
    for (const flag of this.revocations) {
      Atomics.store(flag, 0, 1)
    }
    this.queue.dispose()
  }
}
