import { openAttachmentUploadPacer } from './agent-session-attachment-upload-pacer'
import { abortSignalReason } from '../concurrency/abort-signal-reason'
import { REMOTE_RUNTIME_BULK_WRITE_CONCURRENCY } from '../remote-runtime/rpc/runtime-rpc-call-queue'

export const AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW = 4
export const AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY = 3
const TOO_MANY_UPLOADS_MESSAGE = 'Too many attachment uploads are in progress'

/** Scale upload deadlines by window or bulk-write lane width so slow uplinks don't time out behind buffered chunks. */
export function attachmentUploadTimeoutMs(
  baseTimeoutMs: number,
  options: { windowSize: number; concurrentBatch?: boolean }
): number {
  const laneScale = options.concurrentBatch ? REMOTE_RUNTIME_BULK_WRITE_CONCURRENCY : 1
  return baseTimeoutMs * Math.max(1, options.windowSize, laneScale)
}

export type AttachmentChunkPipeline = {
  readonly signal: AbortSignal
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
  parentSignal?: AbortSignal,
  environmentId?: string
): AttachmentChunkPipeline {
  const pace = environmentId ? openAttachmentUploadPacer(environmentId) : undefined
  const controller = new AbortController()
  const append = async (content: string, offset: number, dispatched: () => void): Promise<void> => {
    const release = pace && (await pace.acquire(controller.signal))
    controller.signal.throwIfAborted()
    await sendChunk(content, offset, dispatched, controller.signal)
    release?.()
  }
  const onParentAbort = (): void => {
    controller.abort(abortSignalReason(parentSignal!))
    pace?.close()
  }
  if (parentSignal?.aborted) {
    onParentAbort()
  } else {
    parentSignal?.addEventListener('abort', onParentAbort, { once: true })
  }
  const close = (): void => {
    pace?.close()
    parentSignal?.removeEventListener('abort', onParentAbort)
  }
  const cancel = (reason?: unknown): void => {
    close()
    if (!controller.signal.aborted) {
      controller.abort(reason)
    }
  }
  if (windowSize <= 1) {
    return {
      signal: controller.signal,
      async push(contentBase64, offset) {
        try {
          await append(contentBase64, offset, () => {})
        } catch (error) {
          cancel(error)
          throw error
        }
      },
      flush: async () => close(),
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
    signal: controller.signal,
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
      const settled = append(contentBase64, offset, markDispatched).catch((error: unknown) => {
        if (!failure.first) {
          failure.first = { error }
          cancel(error)
        }
      })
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
        close()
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
  let pendingStarts = 0
  let releaseEpoch = 0
  const waiters: (() => void)[] = []
  const wakeAll = (): void => {
    for (const wake of waiters.splice(0)) {
      wake()
    }
  }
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
        pendingStarts += 1
        try {
          const started = await start()
          pendingStarts -= 1
          occupied += 1
          return started
        } catch (error) {
          pendingStarts -= 1
          if (occupied === 0 && pendingStarts === 0) {
            wakeAll()
          }
          const isSlotCap =
            error instanceof Error && error.message.includes(TOO_MANY_UPLOADS_MESSAGE)
          if (
            !isSlotCap ||
            (occupied === 0 && pendingStarts === 0 && releaseEpoch === epochBefore)
          ) {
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
      wakeAll()
    }
  }
}
