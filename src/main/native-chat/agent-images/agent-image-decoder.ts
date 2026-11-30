import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import type { AgentImageFitRequest, AgentImageFitResponse } from './agent-image-fit-protocol'

class AgentImageFitError extends Error {}
const decoder = new PrioritySemaphore(1)
let queue: WorkerThreadRequestQueue<AgentImageFitRequest, AgentImageFitResponse> | null = null
const decoderOwner = { signal: new AbortController().signal }

export function agentImageDecoderAvailable(): boolean {
  return queue?.canAccept(decoderOwner) ?? true
}

export async function decodeAgentImage(
  buffer: Buffer,
  signal?: AbortSignal
): Promise<Uint8Array | null> {
  const release = await decoder.acquire(0, signal)
  try {
    signal?.throwIfAborted()
    const worker = (queue ??= new WorkerThreadRequestQueue({
      factory: () =>
        spawnWorkerThread(
          resolveWorkerThreadEntryPath(
            currentWorkerEntryLayout(__dirname),
            'agent-image-fit-worker-entry.js'
          ),
          { name: 'orca-agent-image-fit', resourceLimits: { maxOldGenerationSizeMb: 256 } }
        ),
      idleTeardownMs: 10_000,
      awaitRetirement: true,
      transferList: ({ bytes }) => [bytes.buffer],
      maxConsecutiveDeaths: 3,
      countSpawnFailures: true,
      ownerCrashRetryMs: 30_000,
      createUnavailableError: (message) => new AgentImageFitError(message),
      describeTimeout: () => 'Image preparation timed out',
      describeExit: (code) => `Image preparation exited with code ${code}`,
      describeCrashLoop: (error) => `Image preparation failed: ${error}`,
      onUnavailable: (error) => console.warn('[agent-images] worker unavailable:', error)
    }))
    if (!worker.canAccept(decoderOwner)) {
      return null
    }
    signal?.throwIfAborted()
    const backing = buffer.buffer
    const bytes =
      backing instanceof ArrayBuffer && buffer.byteLength === backing.byteLength
        ? new Uint8Array(backing)
        : new Uint8Array(buffer)
    const response = await worker.dispatch((id) => ({ id, bytes }), 60_000, signal, decoderOwner)
    signal?.throwIfAborted()
    if (!response.ok) {
      throw new AgentImageFitError(response.error)
    }
    return response.bytes
  } finally {
    release()
  }
}
