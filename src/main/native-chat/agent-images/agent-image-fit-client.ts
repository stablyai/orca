import { createHash } from 'node:crypto'
import { access, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import {
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
} from '../../../shared/agent-session/agent-session-attachments'
import { agentImageNeedsFitting } from '../../../shared/clipboard/clipboard-image'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { assertWslUncPathRunning, wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { toLinuxPath, toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'
import { detectImageFileSignature } from '../../../shared/file-content/image-file-signature'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { spawnWorkerThread } from '../../worker-threads/worker-thread-spawn'
import { WorkerThreadRequestQueue } from '../../worker-threads/worker-thread-request-queue'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import { getAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'
import type { PreparedImage } from '../agent-session-attachments/agent-session-fitted-image-uploads'
import { fittedAttachmentUploadId } from '../agent-session-attachments/agent-session-attachment-references'
import { publishAgentImage } from './agent-image-publication'
import { agentImageSourceNeedsFitting, readAgentImageSource } from './agent-image-source'
import type { AgentImageFitRequest, AgentImageFitResponse } from './agent-image-fit-protocol'

class AgentImageFitError extends Error {}
const bufferedImages = new PrioritySemaphore(2)
const decoder = new PrioritySemaphore(1)
const fittingDrafts = new Set<string>()
const publishing = new Map<string, Promise<void>>()
const HASH_SLICE_BYTES = 4 * 1024 * 1024
let queue: WorkerThreadRequestQueue<AgentImageFitRequest, AgentImageFitResponse> | null = null
const decoderOwner = { signal: new AbortController().signal }

export function readableAgentImagePath(path: string): string {
  return windowsFsPath(process.platform === 'win32' ? (toWindowsWslDrivePath(path) ?? path) : path)
}

async function imageDigest(source: Buffer, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256')
  for (let offset = 0; offset < source.length; offset += HASH_SLICE_BYTES) {
    signal?.throwIfAborted()
    hash.update(source.subarray(offset, offset + HASH_SLICE_BYTES))
    if (offset + HASH_SLICE_BYTES < source.length) {
      await yieldToEventLoop()
    }
  }
  return hash.digest('hex')
}

async function decodeAgentImage(buffer: Buffer, signal?: AbortSignal): Promise<Uint8Array | null> {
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
      createUnavailableError: (message) => new AgentImageFitError(message),
      describeTimeout: () => 'Image preparation timed out',
      describeExit: (code) => `Image preparation exited with code ${code}`,
      describeCrashLoop: (error) => `Image preparation failed: ${error}`,
      onUnavailable: (error) => console.warn('[agent-images] worker unavailable:', error)
    }))
    if (worker.isRetiring) {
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

export async function fitAgentImagePath(
  path: string,
  signal?: AbortSignal,
  prepared?: PreparedImage,
  budget?: { remaining: number },
  hold?: (release: () => void) => void
): Promise<string> {
  signal?.throwIfAborted()
  if (budget?.remaining === 0) {
    return path
  }
  try {
    const readablePath = readableAgentImagePath(path)
    if (wslDistroForPath(readablePath)) {
      await assertWslUncPathRunning(readablePath)
      signal?.throwIfAborted()
    }
    if (!prepared && !(await agentImageSourceNeedsFitting(readablePath, signal))) {
      return path
    }
    const store = getAgentSessionAttachmentStore()
    const outputDirectory = store?.rootDir
    if (!outputDirectory) {
      return path
    }
    const release = bufferedImages.tryAcquire()
    if (!release) {
      return path
    }
    try {
      const buffer = await readAgentImageSource(readablePath, signal, budget?.remaining)
      if (!buffer) {
        return path
      }
      if (budget) {
        budget.remaining -= buffer.byteLength
      }
      const signature = detectImageFileSignature(buffer)
      if (!signature) {
        return path
      }
      const digest = await imageDigest(buffer, signal)
      if (prepared && digest === prepared.sha256) {
        const releasePrepared = hold ? store?.fittedImages.hold(prepared.path) : undefined
        if (!hold || releasePrepared) {
          try {
            const file = await lstat(prepared.path).catch(() => null)
            signal?.throwIfAborted()
            if (file?.isFile()) {
              if (releasePrepared) {
                hold?.(releasePrepared)
              }
              return readablePath !== path && path.startsWith('/mnt/')
                ? toLinuxPath(prepared.path)
                : prepared.path
            }
          } catch (error) {
            releasePrepared?.()
            throw error
          }
          releasePrepared?.()
        }
      }
      if (prepared && !agentImageNeedsFitting(buffer.length, readRasterImageDimensions(buffer))) {
        return path
      }
      const uploadId = fittedAttachmentUploadId(
        `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`
      )
      const output = join(
        outputDirectory,
        uploadId,
        `v2-${digest}.${signature.extension === 'jpg' ? 'jpg' : 'png'}`
      )
      const releaseOutput = hold ? store?.fittedImages.hold(output) : undefined
      if (hold && !releaseOutput) {
        return path
      }
      const fittedPath = await runKeyedSerializedOperation(publishing, output, async () => {
        signal?.throwIfAborted()
        const exists = await access(output).then(
          () => true,
          () => false
        )
        signal?.throwIfAborted()
        if (exists) {
          return output
        }
        const bytes = await decodeAgentImage(buffer, signal)
        return bytes ? publishAgentImage({ path: output, bytes }, signal) : null
      }).catch((error: unknown) => {
        releaseOutput?.()
        throw error
      })
      if (signal?.aborted) {
        releaseOutput?.()
        signal.throwIfAborted()
      }
      if (!fittedPath) {
        releaseOutput?.()
        return path
      }
      if (releaseOutput) {
        hold?.(releaseOutput)
      }
      return readablePath !== path && path.startsWith('/mnt/')
        ? toLinuxPath(fittedPath)
        : fittedPath
    } finally {
      release()
    }
  } catch {
    signal?.throwIfAborted()
    return path
  }
}

export function agentMessageHasLocalImages(body: AgentJournalMessageItem): boolean {
  return body.blocks.some((block) => block.type === 'image-ref' && block.path && !block.url)
}

export async function fitAgentMessageImages(
  body: AgentJournalMessageItem,
  {
    signal,
    provider,
    sessionId,
    hold
  }: {
    signal?: AbortSignal
    provider?: string
    sessionId?: string
    hold?: (release: () => void) => void
  } = {}
): Promise<AgentJournalMessageItem> {
  if (!agentMessageHasLocalImages(body)) {
    return body
  }
  if (sessionId && fittingDrafts.has(sessionId)) {
    return body
  }
  if (
    (provider === 'claude' || provider === 'pi') &&
    body.blocks.filter((block) => block.type === 'image-ref').length >
      AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
  ) {
    return body
  }
  const batch = new AbortController()
  const fitted = new Map<string, string>()
  const budget = { remaining: AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES }
  const attachmentSignal = signal ? AbortSignal.any([signal, batch.signal]) : batch.signal
  if (sessionId) {
    fittingDrafts.add(sessionId)
  }
  const reading = mapWithConcurrency(body.blocks, 1, async (block) => {
    attachmentSignal.throwIfAborted()
    if (block.type !== 'image-ref' || !block.path || block.url) {
      return block
    }
    const source = block.path
    const cached = fitted.get(source)
    if (cached !== undefined) {
      return cached === source ? block : { ...block, path: cached }
    }
    const prepared = sessionId
      ? getAgentSessionAttachmentStore()?.fittedImages.find(sessionId, source)
      : undefined
    const path = await fitAgentImagePath(source, attachmentSignal, prepared, budget, hold)
    attachmentSignal.throwIfAborted()
    fitted.set(source, path)
    return path === source ? block : { ...block, path }
  }).finally(() => {
    // Stop withdraws delivery before a read may finish. A retry keeps the same draft limit.
    if (sessionId) {
      fittingDrafts.delete(sessionId)
    }
  })
  try {
    const blocks = await waitForPromiseWithSignal(reading, signal)
    return blocks.some((block, index) => block !== body.blocks[index]) ? { ...body, blocks } : body
  } finally {
    batch.abort()
  }
}
