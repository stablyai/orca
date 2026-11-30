import { stat } from 'node:fs/promises'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../shared/agent-session/agent-session-attachments'
import {
  AGENT_IMAGE_MAX_BYTES,
  agentImageNeedsFitting
} from '../../../shared/clipboard/clipboard-image'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { readRasterImageDimensions } from '../../../shared/file-preview/raster-image-dimensions'

const sourceReads = new PrioritySemaphore(4)
const HEADER_PROBE_BYTES = 64 * 1024
const MAX_HEADER_BYTES = 1024 * 1024

export async function agentImageSourceNeedsFitting(
  path: string,
  signal?: AbortSignal
): Promise<boolean> {
  signal?.throwIfAborted()
  const release = sourceReads.tryAcquire()
  if (!release) {
    return false
  }
  try {
    const info = await stat(path).catch(() => null)
    signal?.throwIfAborted()
    if (!info?.isFile() || info.size > AGENT_SESSION_ATTACHMENT_MAX_BYTES) {
      return false
    }
    if (info.size > AGENT_IMAGE_MAX_BYTES) {
      return true
    }
    const readHeader = async (length: number) => {
      const { buffer } = await readNodeFileWithinLimit(path, length, {
        regularFileOnly: true,
        signal,
        window: { offset: 0, length: Math.min(info.size, length) }
      })
      return readRasterImageDimensions(buffer)
    }
    let dimensions = await readHeader(HEADER_PROBE_BYTES)
    if (!dimensions && info.size > HEADER_PROBE_BYTES) {
      dimensions = await readHeader(MAX_HEADER_BYTES)
    }
    return !dimensions || agentImageNeedsFitting(info.size, dimensions)
  } finally {
    release()
  }
}

export async function readAgentImageSource(
  path: string,
  signal?: AbortSignal,
  remaining = AGENT_SESSION_ATTACHMENT_MAX_BYTES
): Promise<Buffer | null> {
  signal?.throwIfAborted()
  const release = sourceReads.tryAcquire()
  if (!release) {
    return null
  }
  try {
    const { buffer } = await readNodeFileWithinLimit(
      path,
      Math.min(remaining, AGENT_SESSION_ATTACHMENT_MAX_BYTES),
      {
        regularFileOnly: true,
        signal
      }
    )
    return buffer
  } finally {
    release()
  }
}
