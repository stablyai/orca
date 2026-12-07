import { spawnWorkerThread } from '../worker-threads/worker-thread-spawn'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../worker-threads/worker-thread-entry-path'
import {
  knowledgeSourceFrameSchema,
  type KnowledgeSourceFrame,
  type KnowledgeSourceRequest
} from '../../shared/knowledge/knowledge-source-file'

export async function readKnowledgeSourceInWorker(
  source: KnowledgeSourceRequest,
  revalidate: () => Promise<void>,
  consume: (frame: Exclude<KnowledgeSourceFrame, { type: 'done' | 'error' }>) => Promise<void>,
  signal?: AbortSignal,
  watchRevocation?: (revoke: () => void) => () => void
): Promise<void> {
  await revalidate()
  signal?.throwIfAborted()
  const flag = new Int32Array(new SharedArrayBuffer(4))
  const worker = spawnWorkerThread(
    resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      'knowledge-source-file-entry.js'
    ),
    { name: 'orca-knowledge-source' }
  )
  let failure: unknown
  let exited = false
  const fail = (error: unknown) => {
    failure ??=
      error instanceof Error ? error : new Error('Knowledge source attachment was cancelled')
    Atomics.store(flag, 0, 1)
    void worker.terminate()
  }
  worker.on('error', fail)
  worker.once('exit', () => {
    exited = true
  })
  const abort = () => fail(signal?.reason)
  signal?.addEventListener('abort', abort, { once: true })
  const stopWatching = watchRevocation?.(() =>
    fail(new Error('Knowledge source authority was revoked'))
  )
  const next = (message: unknown): Promise<KnowledgeSourceFrame> =>
    new Promise((resolve, reject) => {
      if (failure || exited) {
        reject(failure ?? new Error('Knowledge source worker exited before completing'))
        return
      }
      const cleanup = () => {
        worker.off('message', received)
        worker.off('error', crashed)
        worker.off('exit', ended)
      }
      const received = (value: unknown) => {
        cleanup()
        const parsed = knowledgeSourceFrameSchema.safeParse(value)
        if (parsed.success) {
          resolve(parsed.data)
        } else {
          reject(parsed.error)
        }
      }
      const crashed = (error: Error) => {
        cleanup()
        reject(failure ?? error)
      }
      const ended = () => {
        cleanup()
        reject(failure ?? new Error('Knowledge source worker exited before completing'))
      }
      worker.once('message', received)
      worker.once('error', crashed)
      worker.once('exit', ended)
      try {
        worker.postMessage(message)
      } catch (error) {
        cleanup()
        reject(error)
      }
    })
  try {
    let frame = await next({ source, revocation: flag.buffer })
    for (;;) {
      if (failure) {
        throw failure
      }
      await revalidate()
      if (frame.type === 'error') {
        throw new Error(frame.message)
      }
      if (frame.type === 'done') {
        return
      }
      await consume(frame)
      await revalidate()
      frame = await next('next')
    }
  } finally {
    stopWatching?.()
    signal?.removeEventListener('abort', abort)
    Atomics.store(flag, 0, 1)
    await worker.terminate()
  }
}
