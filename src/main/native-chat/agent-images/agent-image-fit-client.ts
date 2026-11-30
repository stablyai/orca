import { createHash } from 'node:crypto'
import { access, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../shared/agent-session/agent-session-attachments'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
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
import { parseAgentSessionAttachmentStorePath } from '../agent-session-attachments/agent-session-attachment-references'
import { publishAgentImage } from './agent-image-publication'
import { agentImageSourceNeedsFitting, readAgentImageSource } from './agent-image-source'
import type { AgentImageFitRequest, AgentImageFitResponse } from './agent-image-fit-protocol'

export class AgentImageFitError extends Error {}
const bufferedImages = new PrioritySemaphore(2)
const decoder = new PrioritySemaphore(1)
const publishing = new Map<string, Promise<void>>()
const HASH_SLICE_BYTES = 4 * 1024 * 1024
let attempts = 0
let queue: WorkerThreadRequestQueue<AgentImageFitRequest, AgentImageFitResponse> | null = null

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
    await waitForPromiseWithSignal(worker.retired(), signal)
    signal?.throwIfAborted()
    const backing = buffer.buffer
    const bytes =
      backing instanceof ArrayBuffer && buffer.byteLength === backing.byteLength
        ? new Uint8Array(backing)
        : new Uint8Array(buffer)
    // Let a running decode settle while Stop withdraws the send and discards its output.
    const response = await worker.dispatch((id) => ({ id, bytes }), 60_000)
    signal?.throwIfAborted()
    if (!response.ok) {
      throw new AgentImageFitError(response.error)
    }
    return response.bytes
  } finally {
    release()
  }
}

export async function fitAgentImagePath(path: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  if (attempts >= 65) {
    throw new AgentImageFitError('Too many images are being prepared')
  }
  attempts++
  try {
    const readablePath = readableAgentImagePath(path)
    if (!(await agentImageSourceNeedsFitting(readablePath, signal))) {
      return path
    }
    const outputDirectory = getAgentSessionAttachmentStore()?.rootDir
    if (!outputDirectory) {
      return path
    }
    const release = await bufferedImages.acquire(0, signal)
    try {
      const buffer = await readAgentImageSource(readablePath, signal)
      const signature = detectImageFileSignature(buffer)
      if (!signature) {
        return path
      }
      const digest = await imageDigest(buffer, signal)
      const stored = parseAgentSessionAttachmentStorePath(outputDirectory, readablePath)
      const uploadId =
        stored?.uploadId ??
        `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`
      const output = join(
        outputDirectory,
        uploadId,
        `v2-${digest}.${signature.extension === 'jpg' ? 'jpg' : 'png'}`
      )
      const prepared = await runKeyedSerializedOperation(publishing, output, async () => {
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
      })
      if (!prepared) {
        return path
      }
      return readablePath !== path && path.startsWith('/mnt/') ? toLinuxPath(prepared) : prepared
    } finally {
      release()
    }
  } catch (error) {
    signal?.throwIfAborted()
    throw new AgentImageFitError(error instanceof Error ? error.message : String(error))
  } finally {
    attempts--
  }
}

export function agentMessageHasLocalImages(body: AgentJournalMessageItem): boolean {
  return body.blocks.some((block) => block.type === 'image-ref' && block.path && !block.url)
}

export async function fitAgentMessageImages(
  body: AgentJournalMessageItem,
  signal?: AbortSignal,
  fitted = new Map<string, string>(),
  provider?: string
): Promise<AgentJournalMessageItem> {
  if (!agentMessageHasLocalImages(body)) {
    return body
  }
  if (
    (provider === 'claude' || provider === 'pi') &&
    body.blocks.filter((block) => block.type === 'image-ref').length >
      AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
  ) {
    return body
  }
  const preparing = new Map<string, Promise<string>>()
  const batch = new AbortController()
  const attachmentSignal = signal ? AbortSignal.any([signal, batch.signal]) : batch.signal
  try {
    const blocks = await waitForPromiseWithSignal(
      Promise.all(
        body.blocks.map(async (block) => {
          if (block.type !== 'image-ref' || !block.path || block.url) {
            return block
          }
          const source = block.path
          if (block.preparedPath) {
            const root = getAgentSessionAttachmentStore()?.rootDir
            const { preparedPath, ...original } = block
            const stored = root && parseAgentSessionAttachmentStorePath(root, preparedPath)
            if (root && stored) {
              const readyPath = join(root, stored.uploadId, stored.name)
              const file = await lstat(readyPath).catch(() => null)
              attachmentSignal.throwIfAborted()
              if (file?.isFile()) {
                return { ...original, path: readyPath }
              }
            }
          }
          const cached = fitted.get(source)
          if (cached !== undefined) {
            return cached === source ? block : { ...block, path: cached }
          }
          let pending = preparing.get(source)
          if (!pending) {
            pending = fitAgentImagePath(source, attachmentSignal)
            preparing.set(source, pending)
          }
          const path = await pending
          fitted.set(source, path)
          return path === source ? block : { ...block, path }
        })
      ),
      signal
    )
    return blocks.some((block, index) => block !== body.blocks[index]) ? { ...body, blocks } : body
  } finally {
    batch.abort()
  }
}
