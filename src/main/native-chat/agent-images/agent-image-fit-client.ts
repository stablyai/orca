import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { mapWithConcurrency } from '../../../shared/concurrency/map-with-concurrency'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import {
  AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT,
  AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES
} from '../../../shared/agent-session/agent-session-attachments'
import { agentImageNeedsFitting } from '../../../shared/clipboard/clipboard-image'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import { windowsFsPath } from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import { assertWslUncPathRunning, wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { toLinuxPath, toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'
import {
  detectImageFileSignature,
  preserveAnimatedImage
} from '../../../shared/file-content/image-file-signature'
import { agentInlineImageMimeType } from '../../../shared/native-chat/input/composer/agent-inline-image-types'
import type { AgentJournalMessageItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { getAgentSessionAttachmentStore } from '../agent-session-attachments/agent-session-attachment-store-registry'
import type {
  AgentSessionFittedImageUploads,
  PreparedImage
} from '../agent-session-attachments/agent-session-fitted-image-uploads'
import {
  fittedAttachmentUploadId,
  parseAgentSessionAttachmentStorePath
} from '../agent-session-attachments/agent-session-attachment-references'
import { publishAgentImage } from './agent-image-publication'
import {
  agentImageDigest,
  agentImageFileVersion,
  agentImageSourceNeedsFitting,
  readAgentImageSource,
  statAgentImage,
  type AgentImageReadBudget
} from './agent-image-source'
import { agentImageDecoderAvailable, decodeAgentImage } from './agent-image-decoder'

export type AgentImageFitLimits = {
  maxCount: number
  maxTotalBytes: number
  maxBytesPerFile: number
}

export type PrepareAgentMessageImages = (
  body: AgentJournalMessageItem,
  signal?: AbortSignal,
  limits?: AgentImageFitLimits
) => Promise<AgentJournalMessageItem>

const bufferedImages = new PrioritySemaphore(2)
const fittingDrafts = new Set<string>()
const publishing = new Map<string, Promise<void>>()
const IMAGE_PREPARATION_TIMEOUT_MS = 5_000

async function holdReadyFittedImage(
  images: AgentSessionFittedImageUploads,
  path: string,
  hold?: (release: () => void) => void,
  signal?: AbortSignal
): Promise<boolean> {
  const release = images.hold(path)
  if (!release) {
    return false
  }
  let handedOver = false
  try {
    const file = await statAgentImage(path, signal)
    signal?.throwIfAborted()
    if (!file?.isFile()) {
      return false
    }
    if (hold) {
      hold(release)
      handedOver = true
    }
    return true
  } finally {
    if (!handedOver) {
      release()
    }
  }
}

export async function fitAgentImagePath(
  path: string,
  signal?: AbortSignal,
  prepared?: PreparedImage,
  budget?: AgentImageReadBudget,
  hold?: (release: () => void) => void,
  maxBytes?: number
): Promise<string> {
  signal?.throwIfAborted()
  if (agentInlineImageMimeType(path) === 'image/gif') {
    return path
  }
  try {
    const store = getAgentSessionAttachmentStore()
    if (!store) {
      return path
    }
    const drivePath = process.platform === 'win32' ? toWindowsWslDrivePath(path) : null
    const readablePath = windowsFsPath(drivePath ?? path)
    if (wslDistroForPath(readablePath)) {
      await assertWslUncPathRunning(readablePath)
      signal?.throwIfAborted()
    }
    const outputPath = (fitted: string) =>
      readablePath !== path && path.startsWith('/mnt/') ? toLinuxPath(fitted) : fitted
    const owned = parseAgentSessionAttachmentStorePath(store.rootDir, readablePath)
    const verifiedKey = prepared ? `${readablePath}\0${prepared.path}` : readablePath
    const verified = owned && store.fittedImages.findVerified(verifiedKey)
    if (verified) {
      const version = await statAgentImage(readablePath, signal, maxBytes)
      if (
        version &&
        agentImageFileVersion(version) === verified.version &&
        (await holdReadyFittedImage(store.fittedImages, verified.path, hold, signal))
      ) {
        return outputPath(verified.path)
      }
    }
    if (budget?.remaining === 0 || !agentImageDecoderAvailable()) {
      return path
    }
    const release = bufferedImages.tryAcquire()
    if (!release) {
      return path
    }
    try {
      if (
        (!prepared &&
          !(await agentImageSourceNeedsFitting(readablePath, signal, budget, maxBytes))) ||
        !agentImageDecoderAvailable()
      ) {
        return path
      }
      const source = await readAgentImageSource(readablePath, signal, budget, maxBytes)
      if (!source || !agentImageDecoderAvailable()) {
        return path
      }
      const { buffer, stats } = source
      const signature = detectImageFileSignature(buffer)
      if (!signature || preserveAnimatedImage(buffer, signature.extension, 4096)) {
        return path
      }
      const digest = await agentImageDigest(buffer, signal)
      if (
        prepared &&
        digest === prepared.sha256 &&
        (await holdReadyFittedImage(store.fittedImages, prepared.path, hold, signal))
      ) {
        if (owned) {
          store.fittedImages.rememberVerified(
            verifiedKey,
            prepared.path,
            agentImageFileVersion(stats)
          )
        }
        return outputPath(prepared.path)
      }
      if (prepared && !agentImageNeedsFitting(buffer.length, readRasterImageDimensions(buffer))) {
        return path
      }
      const uploadId = fittedAttachmentUploadId(
        `${digest.slice(0, 8)}-${digest.slice(8, 12)}-${digest.slice(12, 16)}-${digest.slice(16, 20)}-${digest.slice(20, 32)}`
      )
      const output = join(
        store.rootDir,
        uploadId,
        `v3-${digest}.${signature.extension === 'jpg' ? 'jpg' : 'png'}`
      )
      const releaseOutput = hold ? store.fittedImages.hold(output) : undefined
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
      if (owned) {
        store.fittedImages.rememberVerified(verifiedKey, fittedPath, agentImageFileVersion(stats))
      }
      return outputPath(fittedPath)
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
  options: {
    signal?: AbortSignal
    provider?: string
    sessionId?: string
    hold?: (release: () => void) => void
    limits?: AgentImageFitLimits
  } = {}
): Promise<AgentJournalMessageItem> {
  const { signal, provider, sessionId, hold, limits } = options
  if (!agentMessageHasLocalImages(body)) {
    return body
  }
  if (sessionId && fittingDrafts.has(sessionId)) {
    return body
  }
  const maxCount =
    limits?.maxCount ??
    (provider === 'claude' || provider === 'pi' ? AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT : Infinity)
  if (body.blocks.filter((block) => block.type === 'image-ref').length > maxCount) {
    return body
  }
  const batch = new AbortController()
  const deadline = AbortSignal.timeout(IMAGE_PREPARATION_TIMEOUT_MS)
  const preparation = signal ? AbortSignal.any([signal, deadline]) : deadline
  const fitted = new Map<string, string>()
  const budget = {
    remaining: Math.min(
      AGENT_SESSION_MESSAGE_IMAGE_MAX_TOTAL_BYTES,
      limits?.maxTotalBytes ?? Infinity
    )
  }
  const attachmentSignal = AbortSignal.any([preparation, batch.signal])
  if (sessionId) {
    fittingDrafts.add(sessionId)
  }
  const reading = mapWithConcurrency(body.blocks, 1, async (block) => {
    attachmentSignal.throwIfAborted()
    if (block.type !== 'image-ref' || !block.path || block.url || fitted.has(block.path)) {
      return
    }
    const images = sessionId ? getAgentSessionAttachmentStore()?.fittedImages : undefined
    const prepared =
      sessionId && images
        ? await (images.findAfterCommit?.(sessionId, block.path, attachmentSignal) ??
            images.find(sessionId, block.path))
        : undefined
    const path = await fitAgentImagePath(
      block.path,
      attachmentSignal,
      prepared,
      budget,
      hold,
      limits?.maxBytesPerFile
    )
    attachmentSignal.throwIfAborted()
    fitted.set(block.path, path)
  }).finally(() => {
    // Stop withdraws delivery before a read may finish. A retry keeps the same draft limit.
    if (sessionId) {
      fittingDrafts.delete(sessionId)
    }
  })
  try {
    await waitForPromiseWithSignal(reading, preparation)
  } catch (error) {
    signal?.throwIfAborted()
    if (!deadline.aborted || error !== deadline.reason) {
      throw error
    }
  } finally {
    batch.abort()
  }
  const blocks = body.blocks.map((block) => {
    const path =
      block.type === 'image-ref' && block.path && !block.url ? fitted.get(block.path) : undefined
    return block.type === 'image-ref' && path && path !== block.path ? { ...block, path } : block
  })
  return blocks.some((block, index) => block !== body.blocks[index]) ? { ...body, blocks } : body
}
