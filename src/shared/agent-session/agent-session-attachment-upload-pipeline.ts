import { abortSignalReason } from '../concurrency/abort-signal-reason'

export const AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW = 4
export const AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY = 3
const TOO_MANY_UPLOADS_MESSAGE = 'Too many attachment uploads are in progress'

/** Scale chunk append deadlines by window size so slower uplinks keep stop-and-wait's per-chunk budget. */
export function attachmentUploadAppendTimeoutMs(baseTimeoutMs: number, windowSize: number): number {
  return baseTimeoutMs * Math.max(1, windowSize)
}

export type AttachmentChunkPipeline = {
  /** Dispatches one chunk in wire order while keeping up to `windowSize` replies in flight. */
  push: (contentBase64: string, offset: number) => Promise<void>
  /** Awaits every in-flight chunk reply before commit; throws the first chunk failure if any. */
  flush: () => Promise<void>
  /** Cancels in-flight or queued chunks and detaches any parent signal listener. */
  cancel: (reason?: unknown) => void
}

export function createAttachmentChunkPipeline(
  sendChunk: (
    contentBase64: string,
    offset: number,
    onDispatched: () => void,
    signal: AbortSignal
  ) => Promise<void>,
  windowSize: number,
  parentSignal?: AbortSignal
): AttachmentChunkPipeline {
  const controller = new AbortController()
  const onParentAbort = (): void => controller.abort(abortSignalReason(parentSignal!))
  if (parentSignal?.aborted) {
    onParentAbort()
  } else {
    parentSignal?.addEventListener('abort', onParentAbort, { once: true })
  }
  const detachParent = (): void => {
    parentSignal?.removeEventListener('abort', onParentAbort)
  }
  const cancel = (reason?: unknown): void => {
    detachParent()
    if (!controller.signal.aborted) {
      controller.abort(reason)
    }
  }
  if (windowSize <= 1) {
    return {
      push: (contentBase64, offset) =>
        sendChunk(contentBase64, offset, () => {}, controller.signal),
      flush: async () => detachParent(),
      cancel
    }
  }
  const inFlight: Promise<void>[] = []
  const failure: { first?: { error: unknown } } = {}
  const throwIfFailed = (): void => {
    if (failure.first) {
      throw failure.first.error
    }
  }
  return {
    async push(contentBase64: string, offset: number): Promise<void> {
      throwIfFailed()
      while (inFlight.length >= windowSize) {
        await inFlight.shift()
        throwIfFailed()
      }
      let markDispatched!: () => void
      const dispatched = new Promise<void>((resolve) => {
        markDispatched = resolve
      })
      const settled = sendChunk(contentBase64, offset, markDispatched, controller.signal).catch(
        (error: unknown) => {
          if (!failure.first) {
            failure.first = { error }
            cancel(error)
          }
        }
      )
      inFlight.push(settled)
      // Wait for wire dispatch (or early settlement/fallback) so the next chunk cannot overtake this one.
      await Promise.race([dispatched, settled])
      throwIfFailed()
    },
    async flush(): Promise<void> {
      try {
        await Promise.all(inFlight)
        inFlight.length = 0
        throwIfFailed()
      } finally {
        detachParent()
      }
    },
    cancel
  }
}

export type AttachmentBatchSlotGate = {
  /** Retries `start` when the host's upload cap is hit while another file in this batch holds a slot. */
  acquire: <T>(start: () => Promise<T>, signal?: AbortSignal) => Promise<T>
  release: () => void
}

export function createAttachmentBatchSlotGate(): AttachmentBatchSlotGate {
  let occupied = 0
  let releaseEpoch = 0
  const waiters: (() => void)[] = []
  const waitForRelease = (signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortSignalReason(signal))
        return
      }
      const onWake = (): void => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }
      const onAbort = (): void => {
        const index = waiters.indexOf(onWake)
        if (index !== -1) {
          waiters.splice(index, 1)
        }
        reject(abortSignalReason(signal!))
      }
      waiters.push(onWake)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  return {
    async acquire<T>(start: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      for (;;) {
        signal?.throwIfAborted()
        const epochBefore = releaseEpoch
        try {
          const started = await start()
          occupied += 1
          return started
        } catch (error) {
          const isSlotCap =
            error instanceof Error && error.message.includes(TOO_MANY_UPLOADS_MESSAGE)
          if (!isSlotCap || (occupied === 0 && releaseEpoch === epochBefore)) {
            throw error
          }
          if (releaseEpoch === epochBefore) {
            await waitForRelease(signal)
          }
        }
      }
    },
    release(): void {
      occupied = Math.max(0, occupied - 1)
      releaseEpoch += 1
      waiters.shift()?.()
    }
  }
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal
): Promise<R[]> {
  signal?.throwIfAborted()
  if (items.length === 0) {
    return []
  }
  const results = Array.from<R>({ length: items.length })
  let nextIndex = 0
  const failure: { first?: { error: unknown } } = {}
  const runWorker = async (): Promise<void> => {
    while (!failure.first) {
      if (signal?.aborted) {
        failure.first ??= { error: abortSignalReason(signal) }
        return
      }
      const index = nextIndex++
      if (index >= items.length) {
        return
      }
      try {
        results[index] = await worker(items[index]!, index)
      } catch (error) {
        failure.first ??= { error }
        return
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, runWorker)
  )
  if (failure.first) {
    throw failure.first.error
  }
  return results
}
