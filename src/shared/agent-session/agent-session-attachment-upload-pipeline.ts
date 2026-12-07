/** Shared bounded chunk pipelining and file-batch concurrency for desktop and web attachment uploads. */

export const AGENT_SESSION_ATTACHMENT_UPLOAD_PIPELINE_WINDOW = 4
export const AGENT_SESSION_ATTACHMENT_UPLOAD_FILE_CONCURRENCY = 3

export type AttachmentChunkPipeline = {
  enqueue: (send: () => Promise<unknown>) => Promise<void>
  flush: () => Promise<void>
  settlePending: () => Promise<void>
}

/** Bounds in-flight chunk RPCs while preserving strict dispatch order and surfacing the first error. */
export function createAttachmentChunkPipeline(maxInFlight: number): AttachmentChunkPipeline {
  const limit = Math.max(1, maxInFlight)
  const inFlight = new Set<Promise<void>>()
  let hasError = false
  let firstError: unknown = null

  const throwIfFailed = (): void => {
    if (hasError) {
      throw firstError
    }
  }

  return {
    async enqueue(send) {
      throwIfFailed()
      while (inFlight.size >= limit) {
        await Promise.race(inFlight)
        throwIfFailed()
      }
      const pending: Promise<void> = send().then(
        () => {
          inFlight.delete(pending)
        },
        (error) => {
          inFlight.delete(pending)
          if (!hasError) {
            hasError = true
            firstError = error
          }
        }
      )
      inFlight.add(pending)
      if (limit === 1) {
        await pending
        throwIfFailed()
      }
    },
    async flush() {
      if (inFlight.size > 0) {
        await Promise.all(inFlight)
      }
      throwIfFailed()
    },
    async settlePending() {
      if (inFlight.size > 0) {
        await Promise.allSettled(inFlight)
      }
    }
  }
}

/** Run up to `concurrency` item uploads in parallel while returning outcomes in original input order. */
export async function mapWithAttachmentConcurrency<TItem, TResult>(
  items: readonly TItem[],
  concurrency: number,
  worker: (item: TItem, index: number) => Promise<TResult>,
  signal?: AbortSignal
): Promise<TResult[]> {
  if (items.length === 0) {
    return []
  }
  const outcomes = Array.from<TResult | undefined>({ length: items.length })
  let nextIndex = 0
  const workerCount = Math.min(Math.max(1, concurrency), items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        signal?.throwIfAborted()
        const index = nextIndex++
        outcomes[index] = await worker(items[index], index)
      }
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every index 0..items.length-1 is populated before Promise.all resolves.
  return outcomes as TResult[]
}
