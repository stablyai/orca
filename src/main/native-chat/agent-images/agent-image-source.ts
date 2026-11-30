import { createHash } from 'node:crypto'
import type { Stats } from 'node:fs'
import { lstat, stat } from 'node:fs/promises'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../shared/agent-session/agent-session-attachments'
import {
  AGENT_IMAGE_MAX_BYTES,
  agentImageNeedsFitting
} from '../../../shared/clipboard/clipboard-image'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import {
  readNodeFileWithinLimit,
  type BoundedNodeFileRead
} from '../../../shared/file-content/node-bounded-file-reader'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'
import {
  detectImageFileSignature,
  preserveAnimatedImage
} from '../../../shared/file-content/image-file-signature'

const sourceReads = new PrioritySemaphore(4)
const HEADER_PROBE_BYTES = 64 * 1024
const MAX_HEADER_BYTES = 1024 * 1024
const HASH_SLICE_BYTES = 4 * 1024 * 1024

export type AgentImageReadBudget = { remaining: number }

export async function agentImageDigest(source: Buffer, signal?: AbortSignal): Promise<string> {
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

export function agentImageFileVersion({ dev, ino, size, mtimeMs, ctimeMs }: Stats): string {
  return `${dev}:${ino}:${size}:${mtimeMs}:${ctimeMs}`
}

function chargeRead(budget?: AgentImageReadBudget): ((bytes: number) => void) | undefined {
  return budget
    ? (bytes) => {
        budget.remaining -= bytes
      }
    : undefined
}

export async function statAgentImage(
  path: string,
  signal?: AbortSignal,
  maxBytes = AGENT_SESSION_ATTACHMENT_MAX_BYTES
): Promise<Stats | null> {
  const release = sourceReads.tryAcquire()
  if (!release) {
    return null
  }
  try {
    signal?.throwIfAborted()
    const info = await lstat(path).catch(() => null)
    signal?.throwIfAborted()
    return info?.isFile() && info.size <= maxBytes ? info : null
  } finally {
    release()
  }
}

export async function agentImageSourceNeedsFitting(
  path: string,
  signal?: AbortSignal,
  budget?: AgentImageReadBudget,
  maxBytes = AGENT_SESSION_ATTACHMENT_MAX_BYTES
): Promise<boolean> {
  signal?.throwIfAborted()
  const release = sourceReads.tryAcquire()
  if (!release) {
    return false
  }
  try {
    const info = await stat(path).catch(() => null)
    signal?.throwIfAborted()
    if (!info?.isFile() || info.size > maxBytes) {
      return false
    }
    const readHeader = async (length: number) => {
      const windowLength = Math.min(info.size, length)
      if (windowLength > (budget?.remaining ?? Infinity)) {
        return null
      }
      const { buffer } = await readNodeFileWithinLimit(path, length, {
        regularFileOnly: true,
        signal,
        window: { offset: 0, length: windowLength },
        onBytesRead: chargeRead(budget)
      })
      return buffer
    }
    const header = await readHeader(HEADER_PROBE_BYTES)
    if (!header) {
      return false
    }
    const signature = detectImageFileSignature(header)
    if (!signature || preserveAnimatedImage(header, signature.extension, 4096)) {
      return false
    }
    if (info.size > AGENT_IMAGE_MAX_BYTES) {
      return true
    }
    let dimensions = readRasterImageDimensions(header)
    if (!dimensions && info.size > HEADER_PROBE_BYTES) {
      const larger = await readHeader(MAX_HEADER_BYTES)
      if (larger) {
        dimensions = readRasterImageDimensions(larger)
      }
    }
    return !dimensions || agentImageNeedsFitting(info.size, dimensions)
  } finally {
    release()
  }
}

export async function readAgentImageSource(
  path: string,
  signal?: AbortSignal,
  budget?: AgentImageReadBudget,
  maxBytes = AGENT_SESSION_ATTACHMENT_MAX_BYTES
): Promise<BoundedNodeFileRead | null> {
  signal?.throwIfAborted()
  // The bounded reader may read one extra byte to detect file growth.
  const limit = budget ? Math.min(budget.remaining - 1, maxBytes) : maxBytes
  if (limit <= 0) {
    return null
  }
  const release = sourceReads.tryAcquire()
  if (!release) {
    return null
  }
  try {
    return await readNodeFileWithinLimit(path, limit, {
      regularFileOnly: true,
      signal,
      onBytesRead: chargeRead(budget)
    })
  } finally {
    release()
  }
}
