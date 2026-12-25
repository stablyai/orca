// A downloaded Google file, held here until the CLI that asked has read it in parts: one reply holding
// a large file would stall the main thread and outgrow a paired server's frame.
import { randomUUID } from 'node:crypto'
import type { GoogleDownloadLimits } from '../../google/google-api-client'
import type {
  GoogleDownloadPart,
  GoogleDownloadReply
} from '../../../shared/google/google-download-types'
import {
  FILE_DOWNLOAD_MAX_BYTES,
  FILE_DOWNLOAD_PART_BYTES,
  FILE_DOWNLOAD_TIMEOUT_MS
} from '../../../shared/tool-output-limits'
import { InvalidArgumentError, type RpcContext } from './core'

type Caller = Pick<RpcContext, 'pairedDeviceId'>
type HeldDownload = {
  pairedDeviceId: string | undefined
  bytes: Buffer
  unread: Set<number>
  expiry: NodeJS.Timeout
}

// Parts are read back to back; a file whose reader went away is dropped after this idle time.
const IDLE_MS = 60_000
const MAX_HELD_BYTES = 5 * FILE_DOWNLOAD_MAX_BYTES

const held = new Map<string, HeldDownload>()
let heldBytes = 0

/** A CLI that can't read parts gets the file inside one reply, so it keeps that reply's limit. */
export function googleDownloadLimits(params: { inParts?: true }): GoogleDownloadLimits {
  return params.inParts
    ? { maxBytes: FILE_DOWNLOAD_MAX_BYTES, timeoutMs: FILE_DOWNLOAD_TIMEOUT_MS }
    : {}
}

export function googleDownloadReply<T extends { bytes: Buffer }>(
  params: { inParts?: true },
  { pairedDeviceId }: Caller,
  { bytes, ...file }: T
): Omit<T, 'bytes'> & GoogleDownloadReply {
  if (!params.inParts || bytes.length <= FILE_DOWNLOAD_PART_BYTES) {
    return { ...file, data: bytes.toString('base64') }
  }
  // Least recently read first, so a file still being read is the last to go.
  for (const oldest of held.keys()) {
    if (heldBytes + bytes.length <= MAX_HELD_BYTES) {
      break
    }
    release(oldest)
  }
  const downloadId = randomUUID()
  const partCount = Math.ceil(bytes.length / FILE_DOWNLOAD_PART_BYTES)
  held.set(downloadId, {
    pairedDeviceId,
    bytes,
    unread: new Set(Array.from({ length: partCount }, (_, part) => part)),
    expiry: setTimeout(() => release(downloadId), IDLE_MS).unref()
  })
  heldBytes += bytes.length
  return { ...file, downloadId, partCount }
}

/** One part, for the caller that asked for the file; once every part was read, the file is released. */
export function readGoogleDownloadPart(
  { downloadId, part }: { downloadId: string; part: number },
  { pairedDeviceId }: Caller
): GoogleDownloadPart {
  const download = held.get(downloadId)
  if (!download || download.pairedDeviceId !== pairedDeviceId) {
    throw new InvalidArgumentError('That staged reply is gone. Run the command again.')
  }
  const offset = part * FILE_DOWNLOAD_PART_BYTES
  const bytes = download.bytes.subarray(offset, offset + FILE_DOWNLOAD_PART_BYTES)
  download.unread.delete(part)
  if (download.unread.size === 0) {
    release(downloadId)
  } else {
    download.expiry.refresh()
    held.delete(downloadId)
    held.set(downloadId, download)
  }
  return { data: bytes.toString('base64') }
}

function release(downloadId: string): void {
  const download = held.get(downloadId)
  if (download) {
    clearTimeout(download.expiry)
    held.delete(downloadId)
    heldBytes -= download.bytes.length
  }
}
