import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { CHAT_FORK_TRANSFER_MAX_BYTES } from '../../../shared/ai-vault/fork-transfer/chat-fork-transfer-limits'
import { ChatForkTransferError } from './chat-fork-transfer-ownership'

type ChunkAck = { acknowledgedOffset: number }

/** The chunk an import is writing, and the last one it wrote. */
export type ChatForkChunkLedger = {
  pending: { offset: number; bytes: Buffer; ack: Promise<ChunkAck> } | null
  last: { offset: number; bytes: Buffer } | null
}

/** An exact retry's answer: it joins the write in flight, or is acknowledged as the chunk already
 *  held, never written twice; null for a chunk that is not one of those. */
export function retriedChatForkChunk(
  ledger: ChatForkChunkLedger,
  offset: number,
  bytes: Buffer
): Promise<ChunkAck> | ChunkAck | null {
  const { pending, last } = ledger
  if (pending && pending.offset === offset && pending.bytes.equals(bytes)) {
    return pending.ack
  }
  return last && last.offset === offset && last.bytes.equals(bytes)
    ? { acknowledgedOffset: offset + bytes.length }
    : null
}

/** A produced export's size, refusing one outside its directory, empty, or past the transfer limit. */
export async function stagedChatForkExportSize(
  filePath: string,
  directory: string
): Promise<number> {
  if (dirname(filePath) !== directory) {
    throw new ChatForkTransferError('chat_fork_source_unavailable')
  }
  const { size } = await stat(filePath)
  if (size > CHAT_FORK_TRANSFER_MAX_BYTES) {
    throw new ChatForkTransferError('chat_fork_transfer_too_large')
  }
  if (size === 0) {
    throw new ChatForkTransferError('chat_fork_source_unavailable')
  }
  return size
}

/** Exactly `length` bytes of a staged export from `offset`; a short read is a damaged file. */
export async function readChatForkChunk(
  filePath: string,
  offset: number,
  length: number
): Promise<Buffer> {
  const buffer = Buffer.alloc(length)
  const handle = await open(filePath, 'r')
  try {
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    if (bytesRead !== length) {
      throw new ChatForkTransferError('chat_fork_transfer_integrity_failed')
    }
  } finally {
    await handle.close()
  }
  return buffer
}

export async function hashChatForkFile(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

type ChunkWriter = {
  write(
    buffer: Buffer,
    offset: number,
    length: number,
    position: number
  ): Promise<{ bytesWritten: number }>
}

/** A positional write may store fewer bytes than asked; loop so a chunk is acked only when whole. */
export async function writeChatForkChunk(
  handle: ChunkWriter,
  bytes: Buffer,
  position: number
): Promise<void> {
  let done = 0
  while (done < bytes.length) {
    const { bytesWritten } = await handle.write(bytes, done, bytes.length - done, position + done)
    if (bytesWritten <= 0) {
      throw new ChatForkTransferError('chat_fork_transfer_integrity_failed')
    }
    done += bytesWritten
  }
}
