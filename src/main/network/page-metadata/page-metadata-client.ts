import type { LinkPreviewPageMetadata } from '../../link-preview/link-preview-page-metadata'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'

type LinkPage = { url: string; contentType: string }
export type PageMetadataRequest = { id: number; body: Uint8Array; link?: LinkPage }
export type PageMetadataResponse = { id: number; metadata: LinkPreviewPageMetadata | null }

// One scan sends all workspace listeners at once. Limit retained payloads as well as call count.
const MAX_PENDING_BYTES = 16 * 1024 * 1024

type ReadPage = (
  body: Buffer,
  link?: LinkPage,
  signal?: AbortSignal
) => Promise<LinkPreviewPageMetadata | null>

function createPageReader(): ReadPage {
  let pendingBytes = 0
  let warned = false

  function warnUnavailable(error: unknown): void {
    if (!warned) {
      warned = true
      console.warn('[browser] page metadata unavailable:', error)
    }
  }

  const queue = new WorkerThreadRequestQueue<PageMetadataRequest, PageMetadataResponse>({
    factory: () =>
      spawnWorkerThread(
        resolveWorkerThreadEntryPath(
          currentWorkerEntryLayout(__dirname),
          'page-metadata-worker-entry.js'
        ),
        { name: 'orca-page-metadata' }
      ),
    idleTeardownMs: 10_000,
    maxConsecutiveDeaths: 3,
    queueCap: { maxQueuedCalls: 64, describeFull: () => 'Page metadata queue is full' },
    deadlineIncludesQueue: true,
    awaitRetirement: true,
    createUnavailableError: (message) => new Error(message),
    describeTimeout: (ms) => `Page metadata timed out after ${ms}ms`,
    describeExit: (code) => `Page metadata worker exited with code ${code}`,
    describeCrashLoop: (error) => `Page metadata worker crashed repeatedly: ${error}`,
    onUnavailable: warnUnavailable
  })

  return async (body, link, signal) => {
    if (pendingBytes + body.byteLength > MAX_PENDING_BYTES) {
      warnUnavailable('Pending pages exceed the metadata budget')
      return null
    }
    pendingBytes += body.byteLength
    try {
      // Once parsing has started, keep text even if the remaining image fetches time out.
      const result = await queue.dispatch(
        (id) => ({ id, body, link }),
        1500,
        signal,
        undefined,
        true
      )
      warned = false
      return result.metadata
    } catch (error) {
      if (!signal?.aborted) {
        warnUnavailable(error)
      }
      return null
    } finally {
      pendingBytes -= body.byteLength
    }
  }
}

// A local scan must not use the preview queue's capacity or its crash recovery allowance.
const workspace = createPageReader()
const preview = createPageReader()

export const readPageMetadata: ReadPage = (body, link, signal) =>
  link ? preview(body, link, signal) : workspace(body, undefined, signal)
