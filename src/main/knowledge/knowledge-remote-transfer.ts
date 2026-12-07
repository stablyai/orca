import { createHash } from 'node:crypto'
import {
  KNOWLEDGE_REMOTE_CHUNK_BYTES,
  KNOWLEDGE_REMOTE_TRANSFER_BYTES,
  knowledgeRemoteChunkSchema,
  type KnowledgeRemoteChunk
} from '../../shared/knowledge/knowledge-remote-protocol'

export function remoteKnowledgeDigest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function remoteKnowledgeBytes(value: unknown): Buffer {
  const bytes = Buffer.from(JSON.stringify(value), 'utf8')
  if (!bytes.length || bytes.length > KNOWLEDGE_REMOTE_TRANSFER_BYTES) {
    throw new Error('Knowledge remote transfer exceeds its byte budget')
  }
  return bytes
}

export function remoteKnowledgeChunk(bytes: Buffer, offset: number): KnowledgeRemoteChunk {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset >= bytes.length) {
    throw new Error('Knowledge remote transfer offset is invalid')
  }
  return {
    offset,
    total: bytes.length,
    sha256: remoteKnowledgeDigest(bytes),
    data: bytes.subarray(offset, offset + KNOWLEDGE_REMOTE_CHUNK_BYTES).toString('base64')
  }
}

export class RemoteKnowledgeTransfer {
  private bytes: Buffer | undefined
  private digest: string | undefined
  private received = 0

  get offset(): number {
    return this.received
  }

  accept(input: KnowledgeRemoteChunk): Buffer | null {
    const chunk = knowledgeRemoteChunkSchema.parse(input)
    const data = Buffer.from(chunk.data, 'base64')
    if (
      data.toString('base64') !== chunk.data ||
      data.length > KNOWLEDGE_REMOTE_CHUNK_BYTES ||
      chunk.offset + data.length > chunk.total
    ) {
      throw new Error('Knowledge remote transfer bytes are invalid')
    }
    if (!this.bytes) {
      if (chunk.offset !== 0) {
        throw new Error('Knowledge remote transfer must start at zero')
      }
      this.bytes = Buffer.alloc(chunk.total)
      this.digest = chunk.sha256
    }
    if (this.bytes.length !== chunk.total || this.digest !== chunk.sha256) {
      throw new Error('Knowledge remote transfer identity changed')
    }
    if (chunk.offset < this.received) {
      if (
        chunk.offset + data.length > this.received ||
        !this.bytes.subarray(chunk.offset, chunk.offset + data.length).equals(data)
      ) {
        throw new Error('Knowledge remote transfer replay changed')
      }
    } else {
      if (chunk.offset !== this.received) {
        throw new Error('Knowledge remote transfer is not contiguous')
      }
      data.copy(this.bytes, chunk.offset)
      this.received += data.length
    }
    if (this.received !== this.bytes.length) {
      return null
    }
    if (remoteKnowledgeDigest(this.bytes) !== this.digest) {
      throw new Error('Knowledge remote transfer digest does not match')
    }
    return this.bytes
  }
}
